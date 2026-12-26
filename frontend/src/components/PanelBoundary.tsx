import { Component, type ReactNode } from "react";

// An invalid style or an unavailable WebGL context should leave the other panels usable.
export class PanelBoundary extends Component<{ name: string; children: ReactNode }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-4 text-xs text-[#575650]">
        <span>{this.props.name}暂时无法显示，其他面板仍可使用。</span>
        <button type="button" className="rounded border border-[#dfded8] bg-white px-3 py-1.5"
          onClick={() => this.setState({ failed: false })}>
          重新加载{this.props.name}
        </button>
      </div>
    );
  }
}
