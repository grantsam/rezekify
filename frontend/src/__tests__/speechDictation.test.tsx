import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ChatOmniInput } from '../components/ChatOmniInput';
import { resolveDictationLanguage } from '../hooks/useSpeechDictation';

class MockSpeechRecognition {
  static instances: MockSpeechRecognition[] = [];
  lang = '';
  continuous = false;
  interimResults = false;
  onresult: ((event: any) => void) | null = null;
  onerror: ((event: any) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn(() => this.onend?.());
  abort = vi.fn(() => this.onend?.());
  constructor() {
    MockSpeechRecognition.instances.push(this);
  }
  emit(transcript: string, isFinal: boolean) {
    this.onresult?.({
      resultIndex: 0,
      results: [{ isFinal, 0: { transcript } }],
    });
  }
}

afterEach(() => {
  delete (window as any).SpeechRecognition;
  delete (window as any).webkitSpeechRecognition;
  MockSpeechRecognition.instances = [];
  document.documentElement.lang = '';
  vi.restoreAllMocks();
});

describe('resolveDictationLanguage', () => {
  it('follows app locale, then browser languages, then id-ID', () => {
    expect(resolveDictationLanguage('en-US', ['id-ID'], 'id-ID')).toBe('en-US');
    expect(resolveDictationLanguage('', ['ms-MY', 'en'], 'en')).toBe('ms-MY');
    expect(resolveDictationLanguage(null, [], 'ja-JP')).toBe('ja-JP');
    expect(resolveDictationLanguage(null, [], null)).toBe('id-ID');
  });
});

describe('web mic dictation', () => {
  it('dictates interim+final text into the composer in the user language, no audio file', async () => {
    (window as any).SpeechRecognition = MockSpeechRecognition;
    Object.defineProperty(window.navigator, 'languages', {
      value: ['en-US'],
      configurable: true,
    });
    const handleSubmit = vi.fn();
    render(<ChatOmniInput onSubmit={handleSubmit} />);

    fireEvent.click(screen.getByRole('button', { name: /Mulai dikte suara/i }));
    const recognition = MockSpeechRecognition.instances[0];
    expect(recognition.lang).toBe('en-US');
    expect(recognition.interimResults).toBe(true);

    act(() => recognition.emit('lunch twenty', false));
    act(() => recognition.emit('lunch twenty five thousand', true));
    fireEvent.click(screen.getByRole('button', { name: /Selesai dikte/i }));
    const textarea = screen.getByLabelText('Pesan chat keuangan') as HTMLTextAreaElement;
    expect(textarea.value).toBe('lunch twenty five thousand');

    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(handleSubmit).toHaveBeenCalledWith('lunch twenty five thousand', null);
  });

  it('rejects honestly when the browser has no SpeechRecognition', () => {
    render(<ChatOmniInput onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Mulai dikte suara/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      /tidak mendukung dikte suara/i,
    );
  });
});
