//! 基于 sherpa-onnx 说话人嵌入的在线余弦聚类：把每段语音归属到稳定的「说话人 N」。
//!
//! 聚类阈值来自 `DiarizationSettings.threshold`（默认 0.55）；`identify_with_embedding` 同时返回
//! 归一化嵌入，供管线查询/写入声纹库（`voiceprint_enabled`）。
use crate::domain::settings::DiarizationSettings;
use crate::providers::model_catalog;
use sherpa_onnx::{SpeakerEmbeddingExtractor, SpeakerEmbeddingExtractorConfig};

/// 模型为 16k 训练（3dspeaker 16k）；管线采样已重采样到 16k，sherpa 流内部按特征采样率处理。
const SAMPLE_RATE: i32 = 16_000;
const MIN_SAMPLES: usize = 1_600;

/// 一次说话人识别结果：聚类标签 + 归一化嵌入向量。
#[derive(Clone, Debug, PartialEq)]
pub struct SpeakerMatch {
    pub label: String,
    pub embedding: Vec<f32>,
}

struct SpeakerCluster {
    centroid: Vec<f32>,
    count: u32,
}

/// 纯聚类状态机（不依赖模型文件，可单测）：按余弦相似度与阈值分配「说话人 N」。
pub struct SpeakerClusterer {
    clusters: Vec<SpeakerCluster>,
    max_speakers: usize,
    threshold: f32,
}

impl SpeakerClusterer {
    pub fn new(max_speakers: u32, threshold: f32) -> Self {
        Self { clusters: Vec::new(), max_speakers: max_speakers.max(1) as usize, threshold: threshold.clamp(0.0, 1.0) }
    }

    /// 分配一个归一化嵌入；返回说话人标签。
    pub fn assign(&mut self, embedding: &[f32]) -> String {
        let mut best: Option<(usize, f32)> = None;
        for (index, cluster) in self.clusters.iter().enumerate() {
            let score = cosine(embedding, &cluster.centroid);
            if best.is_none_or(|(_, best_score)| score > best_score) {
                best = Some((index, score));
            }
        }
        match best {
            Some((index, score)) if score >= self.threshold => {
                self.update(index, embedding);
                label(index)
            }
            _ if self.clusters.len() < self.max_speakers => {
                self.clusters.push(SpeakerCluster { centroid: embedding.to_vec(), count: 1 });
                label(self.clusters.len() - 1)
            }
            Some((index, _)) => {
                self.update(index, embedding);
                label(index)
            }
            None => {
                // 无可用簇且达到上限（理论上不会发生）：归入第一个簇。
                label(0)
            }
        }
    }

    fn update(&mut self, index: usize, embedding: &[f32]) {
        let cluster = &mut self.clusters[index];
        let count = cluster.count as f32;
        let next_count = count + 1.0;
        let merged: Vec<f32> = cluster.centroid.iter().zip(embedding).map(|(centroid, value)| (centroid * count + value) / next_count).collect();
        if let Some(normalized) = normalize(merged) {
            cluster.centroid = normalized;
        }
        cluster.count += 1;
    }
}

pub struct SpeakerTracker {
    extractor: SpeakerEmbeddingExtractor,
    clusterer: SpeakerClusterer,
}

fn normalize(mut vector: Vec<f32>) -> Option<Vec<f32>> {
    let norm = vector.iter().map(|value| value * value).sum::<f32>().sqrt();
    if !norm.is_finite() || norm <= 1e-6 {
        return None;
    }
    for value in &mut vector {
        *value /= norm;
    }
    Some(vector)
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

fn label(index: usize) -> String {
    format!("说话人 {}", index + 1)
}

impl SpeakerTracker {
    pub fn load(cfg: &DiarizationSettings) -> Option<Self> {
        if !cfg.enabled {
            return None;
        }
        let Some(spec) = model_catalog::find_spec(&cfg.embedding_model_id) else {
            log::warn!("未找到说话人嵌入模型配置：{}，已跳过说话人分离", cfg.embedding_model_id);
            return None;
        };
        let Some(file) = spec.files.first() else {
            log::warn!("说话人嵌入模型 {} 缺少文件定义，已跳过说话人分离", spec.id);
            return None;
        };
        let path = model_catalog::model_file_path(spec, &file.file_name);
        if !path.is_file() {
            log::warn!("未找到说话人嵌入模型：{}，已跳过说话人分离", path.display());
            return None;
        }
        let config = SpeakerEmbeddingExtractorConfig {
            model: Some(path.to_string_lossy().into_owned()),
            num_threads: 1,
            debug: false,
            provider: Some("cpu".into()),
        };
        let Some(extractor) = SpeakerEmbeddingExtractor::create(&config) else {
            log::warn!("加载说话人嵌入模型失败：{}，已跳过说话人分离", path.display());
            return None;
        };
        Some(Self { extractor, clusterer: SpeakerClusterer::new(cfg.max_speakers, cfg.threshold) })
    }

    pub fn threshold(&self) -> f32 {
        self.clusterer.threshold
    }

    /// 识别说话人标签（不暴露嵌入）。
    pub fn identify(&mut self, samples: &[f32]) -> Option<String> {
        self.identify_with_embedding(samples).map(|matched| matched.label)
    }

    /// 识别说话人标签并返回归一化嵌入（用于声纹匹配/登记）。
    pub fn identify_with_embedding(&mut self, samples: &[f32]) -> Option<SpeakerMatch> {
        if samples.len() < MIN_SAMPLES {
            return None;
        }
        let stream = self.extractor.create_stream()?;
        stream.accept_waveform(SAMPLE_RATE, samples);
        if !self.extractor.is_ready(&stream) {
            return None;
        }
        let embedding = normalize(self.extractor.compute(&stream)?)?;
        let label = self.clusterer.assign(&embedding);
        Some(SpeakerMatch { label, embedding })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(vector: Vec<f32>) -> Vec<f32> {
        normalize(vector).unwrap()
    }

    #[test]
    fn normalize_rejects_zero_and_non_finite_vectors() {
        assert_eq!(normalize(vec![0.0, 0.0]), None);
        assert_eq!(normalize(vec![f32::NAN, 1.0]), None);
        let unit = normalize(vec![3.0, 4.0]).unwrap();
        assert!((unit[0] - 0.6).abs() < 1e-6 && (unit[1] - 0.8).abs() < 1e-6);
    }

    #[test]
    fn cosine_measures_similarity_of_unit_vectors() {
        let a = normalize(vec![1.0, 0.0, 0.0]).unwrap();
        let b = normalize(vec![1.0, 0.0, 0.0]).unwrap();
        let c = normalize(vec![0.0, 1.0, 0.0]).unwrap();
        assert!((cosine(&a, &b) - 1.0).abs() < 1e-6);
        assert!(cosine(&a, &c).abs() < 1e-6);
        assert_eq!(label(0), "说话人 1");
        assert_eq!(label(3), "说话人 4");
    }

    #[test]
    fn clusterer_assigns_stable_labels_for_similar_embeddings() {
        let mut clusterer = SpeakerClusterer::new(4, 0.55);
        let a = unit(vec![1.0, 0.0, 0.0, 0.0]);
        let a_perturbed = unit(vec![0.98, 0.1, 0.0, 0.0]);
        let b = unit(vec![0.0, 1.0, 0.0, 0.0]);
        assert_eq!(clusterer.assign(&a), "说话人 1");
        assert_eq!(clusterer.assign(&a_perturbed), "说话人 1");
        assert_eq!(clusterer.assign(&b), "说话人 2");
        assert_eq!(clusterer.assign(&a), "说话人 1");
    }

    #[test]
    fn clusterer_threshold_controls_splitting() {
        // 两个嵌入余弦相似度 0.6：阈值 0.55 视为同一人，阈值 0.9 视为两人。
        let x = unit(vec![1.0, 0.0]);
        let y = unit(vec![0.6, 0.8]);
        let mut loose = SpeakerClusterer::new(4, 0.55);
        assert_eq!(loose.assign(&x), "说话人 1");
        assert_eq!(loose.assign(&y), "说话人 1");
        let mut strict = SpeakerClusterer::new(4, 0.9);
        assert_eq!(strict.assign(&x), "说话人 1");
        assert_eq!(strict.assign(&y), "说话人 2");
    }

    #[test]
    fn clusterer_respects_max_speakers() {
        let mut clusterer = SpeakerClusterer::new(2, 0.9);
        let embeddings = [unit(vec![1.0, 0.0, 0.0]), unit(vec![0.0, 1.0, 0.0]), unit(vec![0.0, 0.0, 1.0])];
        assert_eq!(clusterer.assign(&embeddings[0]), "说话人 1");
        assert_eq!(clusterer.assign(&embeddings[1]), "说话人 2");
        // 第三个不同说话人超过上限，归入最相似的已有簇，不再产生「说话人 3」。
        let third = clusterer.assign(&embeddings[2]);
        assert!(third == "说话人 1" || third == "说话人 2");
        assert_eq!(clusterer.clusters.len(), 2);
    }
}
