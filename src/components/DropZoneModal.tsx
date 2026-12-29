import React, { useEffect, useRef, useState } from 'react';
import { FileJson, Lock, Sparkles, UploadCloud, X } from 'lucide-react';

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const ALLOWED_EXT_RE = /\.(json|geojson)$/i;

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
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setLocalError(null);
      return;
    }
    closeBtnRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const validateAndEmit = (file: File) => {
    setLocalError(null);
    if (!ALLOWED_EXT_RE.test(file.name) && file.type !== 'application/json' && file.type !== 'application/geo+json') {
      setLocalError('Please choose a .json or .geojson timeline file.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setLocalError('File exceeds the 25 MB browser safety limit.');
      return;
    }
    onFileSelected(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) validateAndEmit(file);
  };

  const shownError = localError || error;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-dialog-title"
      aria-describedby="upload-dialog-desc"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card">
        <div className="modal-header">
          <div>
            <h2 id="upload-dialog-title">Import Timeline JSON</h2>
            <p id="upload-dialog-desc">
              Drop your Google Timeline or GPS JSON export (up to 25 MB) to animate in 3D isometric space.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close import dialog"
          >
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
            accept=".json,.geojson,application/json,application/geo+json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) validateAndEmit(file);
              e.target.value = '';
            }}
          />
          <div className="dropzone-icon">
            <UploadCloud size={28} />
          </div>
          <strong>Drop JSON file here or click to browse</strong>
          <span>Timeline.json, Records.json, Semantic Location History, GeoJSON, or coordinate arrays</span>
        </button>

        {shownError && (
          <div className="modal-error" role="alert">
            {shownError}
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
            <Lock size={13} /> Parsed 100% locally in your browser — never uploaded.
          </span>
          <button type="button" className="btn btn-secondary" onClick={onLoadDemo}>
            <Sparkles size={14} /> Load Synthetic Test Track
          </button>
        </div>
      </div>
    </div>
  );
}
