import { useRef, useState } from "react";
import { useGT } from "gt-react";
import { FRAMEWORK_REVISION } from "@t3tools/contracts";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "../ui/dialog";

export function AgentPromptDialog({ name, source }: { name: string; source: string }) {
  const gt = useGT();
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const attempt = useRef(0);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const onClose = () => {
    attempt.current += 1;
    setOpen(false);
  };
  const load = async () => {
    const request = ++attempt.current;
    setOpen(true);
    setText(null);
    setFailed(false);
    try {
      const response = await fetch(
        `${import.meta.env.BASE_URL}agents/prompts/${FRAMEWORK_REVISION}/${name}.txt`,
      );
      if (!response.ok) {
        if (request === attempt.current) setFailed(true);
        return;
      }
      const body = await response.text();
      if (body.trimStart().toLowerCase().startsWith("<!doctype html>")) {
        if (request === attempt.current) setFailed(true);
        return;
      }
      if (request === attempt.current) setText(body);
    } catch {
      if (request === attempt.current) setFailed(true);
    }
  };
  return (
    <>
      <Button variant="outline" onClick={() => void load()}>{gt`View agent prompt`}</Button>
      <Dialog
        open={open}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogPopup className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              {gt`Agent prompt`} · {name}
            </DialogTitle>
            <DialogDescription>{gt`Canonical Ahrena role instructions. Provider and project instructions are separate layers. Read-only.`}</DialogDescription>
          </DialogHeader>
          <div className="min-w-0 space-y-3 p-4">
            <p className="break-all text-xs text-muted-foreground">
              {source} · {FRAMEWORK_REVISION.slice(0, 7)}
            </p>
            {text !== null ? (
              <pre
                tabIndex={0}
                className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border p-4 font-mono text-xs leading-relaxed"
              >
                {text}
              </pre>
            ) : (
              <p role="status">
                {failed ? gt`Could not load the agent prompt.` : gt`Loading prompt…`}
              </p>
            )}
            {failed && <Button variant="outline" onClick={() => void load()}>{gt`Retry`}</Button>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>{gt`Close`}</Button>
            <Button
              disabled={text === null}
              onClick={() => {
                if (text !== null) copyToClipboard(text);
              }}
            >
              {isCopied ? gt`Copied` : gt`Copy prompt`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
