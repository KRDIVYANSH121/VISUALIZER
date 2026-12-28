import React, { useRef, useState } from 'react';
import { FileJson, Lock, Sparkles, UploadCloud, X } from 'lucide-react';

interface DropZoneModalProps {
  isOpen: boolean;
  onClose: () => void;
  onFileSelected: (file: File) => void;
  onLoadDemo: () => void;
  error: string | null;
}

export function DropZoneModal({
  isOpen,
  onClose,
  onFileSelected,
  onLoadDemo,
  error,
}: DropZoneModalProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  if (!isOpen) return null;

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onFileSelected(file);
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="upload-dialog-title">
      <div className="modal-card">
        <div className="modal-header">
          <div>
            <h2 id="upload-dialog-title">Import Timeline JSON</h2>
            <p>Drop your Google Timeline or GPS JSON export to animate and render a video.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close import dialog">
            <X size={18} />
          </button>
        </div>

        <button
          type="button"
          className={`dropzone ${isDragging ? 'is-dragging' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          onClick={() => inputRef.current?.click()}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".json,.geojson,application/json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onFileSelected(file);
              e.target.value = '';
            }}
          />
          <div className="dropzone-icon">
            <UploadCloud size={28} />
          </div>
          <strong>Drop JSON file here or click to browse</strong>
          <span>Supports Timeline.json, Records.json, Semantic Location History, GeoJSON, or coordinate arrays</span>
        </button>

        {error && (
          <div className="modal-error" role="alert">
            {error}
          </div>
        )}

        <div className="format-grid">
          <div className="format-item">
            <FileJson size={14} />
            <span>On-Device <code>Timeline.json</code></span>
          </div>
          <div className="format-item">
            <FileJson size={14} />
            <span>Takeout <code>Records.json</code></span>
          </div>
          <div className="format-item">
            <FileJson size={14} />
            <span>Semantic Location History</span>
          </div>
          <div className="format-item">
            <FileJson size={14} />
            <span>GeoJSON / Custom JSON</span>
          </div>
        </div>

        <div className="modal-footer">
          <span className="privacy-note">
            <Lock size={13} /> Parsed locally in your browser — location history stays on your device.
          </span>
          <button type="button" className="btn btn-secondary" onClick={onLoadDemo}>
            <Sparkles size={14} /> Load Synthetic Test Track
          </button>
        </div>
      </div>
    </div>
  );
}
