/** 说话人配色：按名称稳定映射到同一色相，供字幕、悬浮窗与筛选标签共用。 */
export interface SpeakerPalette {
  hue: number;
  color: string;
  background: string;
  border: string;
}

export function speakerPalette(name: string): SpeakerPalette {
  let hash = 0;
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) | 0;
  }
  const hue = Math.abs(hash) % 360;
  return {
    hue,
    color: `hsl(${hue} 62% 48%)`,
    background: `hsl(${hue} 62% 48% / 0.14)`,
    border: `hsl(${hue} 62% 48% / 0.45)`,
  };
}
