import { useRef } from 'react';

export function OpenFileButton({ className, onOpenFile }: { className?: string; onOpenFile: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={className} onClick={() => input.current?.click()}>
        Open file
      </button>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Otherwise choosing the same file again would not fire the event.
          e.target.value = '';
          if (file) {
            onOpenFile(file);
          }
        }}
      />
    </>
  );
}
