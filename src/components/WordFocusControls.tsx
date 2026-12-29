import React from 'react';
import { useI18n } from '../i18n';
import {
  focusStrength,
  WORD_FOCUS_LEVELS,
  WordFocusSettings,
} from '../reader/wordFocus';

function FocusSlider({
  label,
  steps,
  min,
  value,
  onChange,
}: {
  label: string;
  steps: string[];
  min: number;
  value: number;
  onChange: (value: number) => void;
}) {
  const description = steps[value - min];
  return (
    <label className="fab-focus-slider">
      <span className="fab-typo-label">
        {label}
        <span className="fab-focus-description">{description}</span>
      </span>
      <span className="fab-focus-range">
        <input
          type="range"
          min={min}
          max={min + steps.length - 1}
          step={1}
          value={value}
          aria-label={label}
          aria-valuetext={`${value} · ${description}`}
          style={
            {
              '--focus-position': `${((value - min) / (steps.length - 1)) * 100}%`,
            } as React.CSSProperties
          }
          onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
        />
        <span className="fab-focus-ticks" aria-hidden="true">
          {steps.map((_, i) => (
            <span key={i} className={i + min === value ? 'active' : undefined}>
              {i + min}
            </span>
          ))}
        </span>
      </span>
    </label>
  );
}

export default function WordFocusControls({
  settings,
  onChange,
}: {
  settings: WordFocusSettings;
  onChange: (settings: WordFocusSettings) => void;
}) {
  const { t } = useI18n();
  const { wordFocus, saccadeInterval } = settings;
  return (
    <>
      <div className="fab-typo-row">
        <span className="fab-typo-label" id="fab-word-focus">
          {t.reader.wordFocus}
        </span>
        <div
          className="fab-font-options fab-focus-options"
          role="group"
          aria-labelledby="fab-word-focus"
        >
          {WORD_FOCUS_LEVELS.map((level) => (
            <button
              key={level}
              type="button"
              className={`fab-font-btn ${wordFocus === level ? 'active' : ''}`}
              aria-pressed={wordFocus === level}
              onClick={() => {
                if (wordFocus !== level)
                  onChange({ ...settings, wordFocus: level });
              }}
            >
              {t.reader.wordFocusLevels[level]}
            </button>
          ))}
        </div>
      </div>
      {wordFocus !== 'off' && (
        <div className="fab-focus-settings">
          <FocusSlider
            label={t.reader.saccadeInterval}
            steps={t.reader.saccadeSteps}
            min={0}
            value={saccadeInterval}
            onChange={(saccadeInterval) =>
              onChange({ ...settings, saccadeInterval })
            }
          />
          <FocusSlider
            label={t.reader.fixationStrength}
            steps={t.reader.fixationSteps}
            min={1}
            value={focusStrength(settings)}
            onChange={(fixationStrength) =>
              onChange({ ...settings, fixationStrength })
            }
          />
        </div>
      )}
    </>
  );
}
