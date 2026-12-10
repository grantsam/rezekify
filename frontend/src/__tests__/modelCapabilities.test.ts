import { describe, expect, it } from 'vitest';
import { inferModelCapabilities } from '../utils/modelCapabilities';

describe('inferModelCapabilities', () => {
  it('detects whisper and transcribe models as audio-only', () => {
    expect(inferModelCapabilities('whisper-large-v3')).toEqual({
      supports_text: false,
      supports_vision: false,
      supports_audio: true,
    });
    expect(inferModelCapabilities('gpt-4o-transcribe')).toEqual({
      supports_text: false,
      supports_vision: false,
      supports_audio: true,
    });
  });

  it('detects standard Gemini multimodal models as text + vision + audio', () => {
    expect(inferModelCapabilities('gemini-2.5-flash')).toEqual({
      supports_text: true,
      supports_vision: true,
      supports_audio: true,
    });
    expect(inferModelCapabilities('gemini-2.0-flash-lite')).toEqual({
      supports_text: true,
      supports_vision: true,
      supports_audio: true,
    });
    expect(inferModelCapabilities('gemini-1.5-pro')).toEqual({
      supports_text: true,
      supports_vision: true,
      supports_audio: true,
    });
    expect(inferModelCapabilities('gemini-embedding-001')).toEqual({
      supports_text: false,
      supports_vision: false,
      supports_audio: false,
    });
  });

  it('detects vision-capable models across OpenAI, Anthropic, Llama 4, Pixtral, Llava, and Qwen VL', () => {
    for (const model of [
      'meta-llama/llama-4-scout-17b-16e-instruct',
      'meta-llama/llama-4-maverick-17b-128e-instruct',
      'mistralai/pixtral-12b:free',
      'llava-v1.6-34b',
      'qwen/qwen2.5-vl-72b-instruct:free',
      'qwen2-vl-7b-instruct',
      'qwen-vl-max',
      'gpt-4o',
      'gpt-4.1-mini',
      'claude-3-7-sonnet-20250219',
      'claude-sonnet-4-20250514',
      'claude-opus-4-20250514',
      'claude-haiku-4-20250514',
    ]) {
      expect(inferModelCapabilities(model)).toEqual({
        supports_text: true,
        supports_vision: true,
        supports_audio: false,
      });
    }
  });

  it('detects stt, realtime, and audio keywords as audio-capable and excludes TTS-only models', () => {
    expect(inferModelCapabilities('playai-tts')).toEqual({
      supports_text: false,
      supports_vision: false,
      supports_audio: false,
    });
    expect(inferModelCapabilities('gemini-2.5-flash-preview-tts')).toEqual({
      supports_text: false,
      supports_vision: false,
      supports_audio: false,
    });
    expect(inferModelCapabilities('canopylabs/orpheus-v1-english')).toEqual({
      supports_text: false,
      supports_vision: false,
      supports_audio: false,
    });
    expect(inferModelCapabilities('gpt-4o-realtime-preview')).toEqual({
      supports_text: true,
      supports_vision: true,
      supports_audio: true,
    });
    expect(inferModelCapabilities('deepgram-stt-v2')).toEqual({
      supports_text: true,
      supports_vision: false,
      supports_audio: true,
    });
  });

  it('defaults standard text chat models to text-only', () => {
    expect(inferModelCapabilities('llama-3.3-70b-versatile')).toEqual({
      supports_text: true,
      supports_vision: false,
      supports_audio: false,
    });
    expect(inferModelCapabilities('deepseek/deepseek-r1:free')).toEqual({
      supports_text: true,
      supports_vision: false,
      supports_audio: false,
    });
  });
});
