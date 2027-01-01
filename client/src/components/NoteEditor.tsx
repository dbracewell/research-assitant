import { useEffect, useId, useRef, useState } from 'react';

const NOTE_MAX_LENGTH = 500;

type NoteEditorProps = {
  initialNote: string;
  onSave: (value: string) => Promise<boolean>;
  saving: boolean;
  saved: boolean;
  context: string;
};

export function NoteEditor({ initialNote, onSave, saving, saved, context }: NoteEditorProps) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(initialNote);
  const [saveError, setSaveError] = useState<string | null>(null);
  const wasEditingRef = useRef(false);
  const inputId = useId();
  const countId = `${inputId}-count`;
  const editButtonId = `${inputId}-edit`;
  const dirty = editing && value !== initialNote;
  const label = `Personal note for ${context}`;

  useEffect(() => {
    if (!editing) setValue(initialNote);
  }, [initialNote, editing]);

  useEffect(() => {
    if (wasEditingRef.current && !editing) {
      document.getElementById(editButtonId)?.focus();
    }
    wasEditingRef.current = editing;
  }, [editing, editButtonId]);

  const save = async () => {
    setSaveError(null);
    const didSave = await onSave(value);
    if (didSave) {
      setEditing(false);
    } else {
      setSaveError('The note was not saved. Your changes are still here; try again.');
    }
  };

  if (editing) {
    return (
      <div className="note-editor note-editor--editing">
        <label htmlFor={inputId}>{label}</label>
        <textarea
          id={inputId}
          value={value}
          onChange={event => {
            setValue(event.target.value.slice(0, NOTE_MAX_LENGTH));
            setSaveError(null);
          }}
          maxLength={NOTE_MAX_LENGTH}
          placeholder="Short personal note (max 500 characters)"
          rows={3}
          aria-describedby={countId}
          autoFocus
        />
        <div className="note-editor__meta">
          <span id={countId}>{value.length}/{NOTE_MAX_LENGTH} characters</span>
          <div className="button-row">
            <button type="button" className="button button--primary button--small" onClick={() => void save()} disabled={saving || !dirty}>
              {saving ? 'Saving…' : 'Save note'}
            </button>
            <button
              type="button"
              className="button button--small"
              onClick={() => {
                setValue(initialNote);
                setSaveError(null);
                setEditing(false);
              }}
              disabled={saving}
            >
              Cancel
            </button>
          </div>
        </div>
        {saveError ? <p className="inline-error" role="alert"><strong>Error:</strong> {saveError}</p> : null}
      </div>
    );
  }

  return (
    <div className="note-editor">
      <div className="note-editor__display">
        <span className="field-label">{label}</span>
        {initialNote ? <p>{initialNote}</p> : <p className="muted">No note yet.</p>}
      </div>
      <div className="note-editor__actions">
        <button
          id={editButtonId}
          type="button"
          className="button button--small"
          onClick={() => {
            setValue(initialNote);
            setSaveError(null);
            setEditing(true);
          }}
          aria-label={`${initialNote ? 'Edit' : 'Add'} note for ${context}`}
        >
          {initialNote ? 'Edit note' : 'Add note'}
        </button>
        {saved ? <span className="save-confirmation" role="status">Saved</span> : null}
      </div>
    </div>
  );
}
