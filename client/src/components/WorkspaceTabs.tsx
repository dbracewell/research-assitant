import { useRef } from 'react';
import type { KeyboardEvent } from 'react';
import type { WorkspaceTab } from '../types';

const tabs: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'papers', label: 'Papers' },
  { id: 'ideas', label: 'Ideas' },
  { id: 'runs', label: 'Runs' },
];

export function WorkspaceTabs({ tab, onChange }: { tab: WorkspaceTab; onChange: (tab: WorkspaceTab) => void }) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % tabs.length;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (index - 1 + tabs.length) % tabs.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = tabs.length - 1;
    if (nextIndex === null) return;

    event.preventDefault();
    const nextTab = tabs[nextIndex];
    onChange(nextTab.id);
    buttonRefs.current[nextIndex]?.focus();
  };

  return (
    <div className="tabs" role="tablist" aria-label="Research views">
      {tabs.map((item, index) => (
        <button
          key={item.id}
          ref={node => { buttonRefs.current[index] = node; }}
          type="button"
          role="tab"
          id={`tab-${item.id}`}
          aria-controls={`panel-${item.id}`}
          aria-selected={tab === item.id}
          tabIndex={tab === item.id ? 0 : -1}
          className="tab"
          onClick={() => onChange(item.id)}
          onKeyDown={event => handleKeyDown(event, index)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
