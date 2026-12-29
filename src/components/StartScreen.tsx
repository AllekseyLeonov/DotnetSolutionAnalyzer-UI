import { OpenFileButton } from './OpenFileButton';

const COMMAND = 'dotnet run --project analyzer/src/ApiAnalyzer.Cli -- <API folder> --out schema.json';

interface Props {
  onOpenFile: (file: File) => void;
  onOpenText: (text: string) => void;
}

export function StartScreen({ onOpenFile, onOpenText }: Props) {
  async function openSample() {
    const { default: sample } = await import('../schema/sample.json?raw');
    onOpenText(sample);
  }

  return (
    <main className="start">
      <h1>API schema</h1>
      <p>
        Open a JSON file created by ApiAnalyzer or drop it here. The file stays in your browser and is not sent anywhere.
      </p>
      <div className="start-actions">
        <OpenFileButton className="primary" onOpenFile={onOpenFile} />
        <button type="button" onClick={() => void openSample()}>
          Show sample
        </button>
      </div>
      <p className="start-hint">To create a file for your own API:</p>
      <pre>{COMMAND}</pre>
    </main>
  );
}
