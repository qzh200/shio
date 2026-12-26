//! 基于 sherpa-onnx 说话人嵌入的在线余弦聚类：把每段语音归属到稳定的「说话人 N」。
use crate::domain::settings::DiarizationSettings;
use crate::providers::model_catalog;
use sherpa_onnx::{SpeakerEmbeddingExtractor, SpeakerEmbeddingExtractorConfig};
/// 模型为 16k 训练（3dspeaker 16k）；管线采样已重采样到 16k，sherpa 流内部按特征采样率处理。
const SAMPLE_RATE: i32 = 16_000;
const COSINE_THRESHOLD: f32 = 0.55;
const MIN_SAMPLES: usize = 1_600;
struct SpeakerCluster {
    centroid: Vec<f32>,
    count: u32,
}
pub struct SpeakerTracker {
    extractor: SpeakerEmbeddingExtractor,
    clusters: Vec<SpeakerCluster>,
    max_speakers: usize,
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
        Some(Self { extractor, clusters: Vec::new(), max_speakers: cfg.max_speakers.max(1) as usize })
    }
    pub fn identify(&mut self, samples: &[f32]) -> Option<String> {
        if samples.len() < MIN_SAMPLES {
            return None;
        }
        let stream = self.extractor.create_stream()?;
        stream.accept_waveform(SAMPLE_RATE, samples);
        if !self.extractor.is_ready(&stream) {
            return None;
        }
        let embedding = normalize(self.extractor.compute(&stream)?)?;
        let mut best: Option<(usize, f32)> = None;
        for (index, cluster) in self.clusters.iter().enumerate() {
            let score = cosine(&embedding, &cluster.centroid);
            if best.is_none_or(|(_, best_score)| score > best_score) {
                best = Some((index, score));
            }
        }
        match best {
            Some((index, score)) if score >= COSINE_THRESHOLD => {
                self.update(index, &embedding);
                Some(label(index))
            }
            _ if self.clusters.len() < self.max_speakers => {
                self.clusters.push(SpeakerCluster { centroid: embedding, count: 1 });
                Some(label(self.clusters.len() - 1))
            }
            Some((index, _)) => {
                self.update(index, &embedding);
                Some(label(index))
            }
            None => None,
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
