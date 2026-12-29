import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || 'Unexpected rendering error.' };
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="error-boundary" role="alert">
        <AlertTriangle size={28} />
        <h2>Something went wrong</h2>
        <p>{this.state.message}</p>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            this.setState({ hasError: false, message: '' });
            window.location.reload();
          }}
        >
          <RotateCcw size={14} /> Reload Studio
        </button>
      </div>
    );
  }
}
