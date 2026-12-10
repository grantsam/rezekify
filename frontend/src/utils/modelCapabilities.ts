export interface InferredModelCapabilities {
  supports_text: boolean;
  supports_vision: boolean;
  supports_audio: boolean;
}

const VISION_TOKENS = [
  'vision',
  'llama-4',
  'scout',
  'maverick',
  'pixtral',
  'llava',
  'qwen-vl',
  'qwen2-vl',
  'qwen2.5-vl',
  '-vl',
  'vl-',
  'gpt-4o',
  'gpt-4.1',
  'gpt-4-turbo',
  'claude-3',
  'claude-4',
  'claude-sonnet-4',
  'claude-opus-4',
  'claude-haiku-4',
  'sonnet-4',
  'opus-4',
  'haiku-4',
];

const AUDIO_TOKENS = ['tts', 'stt', 'realtime', 'audio'];

/**
 * Infers text, vision, and audio capabilities from a model identifier string.
 */
export function inferModelCapabilities(modelName: string): InferredModelCapabilities {
  const lower = (modelName || '').trim().toLowerCase();
  if (!lower) {
    return { supports_text: true, supports_vision: false, supports_audio: false };
  }

  if (lower.includes('whisper') || lower.includes('transcribe')) {
    return { supports_text: false, supports_vision: false, supports_audio: true };
  }

  if (/\b(?:tts|orpheus)\b/.test(lower) || lower.includes('playai-tts')) {
    return { supports_text: false, supports_vision: false, supports_audio: false };
  }

  if (lower.startsWith('gemini') || lower.includes('gemini-')) {
    if (lower.includes('embedding') || lower.includes('imagen') || lower.includes('veo')) {
      return { supports_text: false, supports_vision: false, supports_audio: false };
    }
    if (lower === 'gemini-pro') {
      return { supports_text: true, supports_vision: false, supports_audio: false };
    }
    if (lower.includes('pro-vision')) {
      return { supports_text: true, supports_vision: true, supports_audio: false };
    }
    return { supports_text: true, supports_vision: true, supports_audio: true };
  }

  const supportsVision = VISION_TOKENS.some((token) => lower.includes(token));
  const supportsAudio = AUDIO_TOKENS.some((token) => lower.includes(token));
  return {
    supports_text: true,
    supports_vision: supportsVision,
    supports_audio: supportsAudio,
  };
}
