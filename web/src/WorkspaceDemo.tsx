import { useState } from "react";
import { ArrowLeft, ArrowUpRight, RotateCcw } from "lucide-react";
import Dashboard from "./Dashboard";
import { Button } from "./components/ui/button";
import { ConfirmDialogProvider } from "./components/ConfirmDialog";
import { demoWorkspace, resetDemoData } from "./demo-data";
import "./workspace-demo.css";

export default function WorkspaceDemo() {
  const embedded = window.self !== window.top;
  const [version, setVersion] = useState(0);

  function reset() {
    resetDemoData();
    setVersion((current) => current + 1);
  }

  return <div className="demo-app">
    <header className="demo-app-bar">
      <div><strong>Demo workspace</strong><small>Sample data resets on reload.</small></div>
      <div className="demo-app-actions">
        <Button variant="ghost" size="sm" onClick={reset}><RotateCcw size={14} /> Reset</Button>
        {embedded
          ? <Button variant="outline" size="sm" asChild><a href="/demo" target="_blank" rel="noopener">Open full demo <ArrowUpRight size={14} /></a></Button>
          : <><Button variant="ghost" size="sm" asChild><a href="/#try-stockroom"><ArrowLeft size={14} /> Home</a></Button>
            <Button size="sm" asChild><a href="/?screen=signup">Start free <ArrowUpRight size={14} /></a></Button></>}
      </div>
    </header>
    <ConfirmDialogProvider key={version}>
      <Dashboard demo workspace={demoWorkspace} onSignOut={reset} />
    </ConfirmDialogProvider>
  </div>;
}
