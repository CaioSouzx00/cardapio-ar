import React from "react";
import {
  classifyViewerException,
  createViewerFailure,
  type ViewerFailureInfo,
} from "./model-viewer-failure";

type ViewerErrorBoundaryProps = {
  children: React.ReactNode;
  fallback: React.ReactNode;
  onFailure: (failure: ViewerFailureInfo) => void;
};

type ViewerErrorBoundaryState = {
  hasError: boolean;
};

export class ViewerErrorBoundary extends React.Component<
  ViewerErrorBoundaryProps,
  ViewerErrorBoundaryState
> {
  override state: ViewerErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ViewerErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: unknown): void {
    const category = classifyViewerException(error);
    this.props.onFailure(createViewerFailure(category));
  }

  override render(): React.ReactNode {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}
