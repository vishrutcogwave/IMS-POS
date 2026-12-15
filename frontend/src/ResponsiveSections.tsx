import { useState } from 'react';

export type Choice = { value: string; label: string; disabled?: boolean };

/** A compact alternative to a long row of section tabs. */
export function SectionPicker({ label, value, choices, onChange }: {
  label: string; value: string; choices: Choice[]; onChange: (value: string) => void;
}) {
  return <label className="field compact-section-picker"><span>{label}</span>
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {choices.map(choice => <option key={choice.value} value={choice.value} disabled={choice.disabled}>{choice.label}</option>)}
    </select>
  </label>;
}

/** Search a long list while retaining the selected value and native validation. */
export function SearchableChoice({ label, value, choices, onChange, placeholder = 'Select an option', required = false }: {
  label: string; value: string; choices: Choice[]; onChange: (value: string) => void; placeholder?: string; required?: boolean;
}) {
  const [query, setQuery] = useState('');
  const filtered = choices.filter(choice => choice.value === value || choice.label.toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="searchable-choice">
    <input type="search" aria-label={`Search ${label}`} placeholder={`Search ${label.toLowerCase()}…`} value={query} onChange={event => setQuery(event.target.value)} />
    <select aria-label={label} required={required} value={value} onChange={event => { onChange(event.target.value); setQuery(''); }}>
      <option value="" disabled={required}>{filtered.length ? placeholder : 'No matching options'}</option>
      {filtered.map(choice => <option key={choice.value} value={choice.value} disabled={choice.disabled}>{choice.label}</option>)}
    </select>
  </div>;
}
