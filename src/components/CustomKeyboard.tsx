import { useEffect } from 'react';
import type { KeyboardLayout } from '../types/word.ts';

const QWERTY_ROWS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm'],
];

const ABC_ROWS = [
  ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
  ['j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r'],
  ['s', 't', 'u', 'v', 'w', 'x', 'y', 'z'],
];

interface CustomKeyboardProps {
  value: string;
  layout: KeyboardLayout;
  disabled?: boolean;
  submitLabel?: string;
  showPunctuation?: boolean;
  onChange: (nextValue: string) => void;
  onSubmit: () => void;
}

/**
 * Custom touch-first on-screen keyboard designed specifically for iPad/tablet
 * spelling practice: completely bypasses the native iOS keyboard so QuickType,
 * autocorrect, and spellcheck red underlines can never leak hints.
 * Also supports physical hardware keyboards via window keydown events.
 */
export function CustomKeyboard({
  value,
  layout,
  disabled = false,
  submitLabel = 'Check',
  showPunctuation = true,
  onChange,
  onSubmit,
}: CustomKeyboardProps) {
  const rows = layout === 'abc' ? ABC_ROWS : QWERTY_ROWS;

  const appendChar = (char: string) => {
    if (disabled) return;
    if (value.length >= 64) return;
    onChange(value + char);
  };

  const handleBackspace = () => {
    if (disabled || value.length === 0) return;
    onChange(value.slice(0, -1));
  };

  useEffect(() => {
    if (disabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // Ignore shortcuts or typing inside dialogs/inputs
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (document.querySelector('dialog[open]')) return;

      if (e.key === 'Backspace') {
        e.preventDefault();
        if (value.length > 0) onChange(value.slice(0, -1));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (value.trim().length > 0) onSubmit();
      } else if (e.key.length === 1 && /^[a-zA-Z\s'-]$/.test(e.key)) {
        e.preventDefault();
        if (value.length < 64) onChange(value + e.key.toLowerCase());
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [disabled, value, onChange, onSubmit]);

  return (
    <div
      className="custom-keyboard"
      role="group"
      aria-label="Spelling keyboard without hints"
    >
      {rows.map((row, rowIndex) => (
        <div className="kb-row" key={rowIndex}>
          {row.map((letter) => (
            <button
              key={letter}
              type="button"
              className="kb-key"
              disabled={disabled}
              onClick={() => appendChar(letter)}
              aria-label={`Letter ${letter}`}
            >
              {letter}
            </button>
          ))}
          {rowIndex === 2 ? (
            <button
              type="button"
              className="kb-key kb-key-wide"
              disabled={disabled || value.length === 0}
              onClick={handleBackspace}
              aria-label="Delete last letter"
            >
              ⌫
            </button>
          ) : null}
        </div>
      ))}

      <div className="kb-row">
        {showPunctuation ? (
          <>
            <button
              type="button"
              className="kb-key"
              disabled={disabled}
              onClick={() => appendChar('-')}
              aria-label="Hyphen"
            >
              -
            </button>
            <button
              type="button"
              className="kb-key"
              disabled={disabled}
              onClick={() => appendChar("'")}
              aria-label="Apostrophe"
            >
              &apos;
            </button>
          </>
        ) : null}
        <button
          type="button"
          className="kb-key kb-key-space"
          disabled={disabled}
          onClick={() => appendChar(' ')}
          aria-label="Space"
        >
          space
        </button>
        <button
          type="button"
          className="kb-key kb-key-submit"
          disabled={disabled || value.trim().length === 0}
          onClick={onSubmit}
        >
          {submitLabel}
        </button>
      </div>
    </div>
  );
}
