import { useState, lazy, Suspense } from "react";
import { BookOpenIcon } from "lucide-react";
import { useGT } from "gt-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Button } from "../ui/button";

const MessageDialog = lazy(async () => ({
  default: (await import("../MemoryWorkspace")).MemoryMessage,
}));
export function SaveMemoryMessage({ thread, text }: { thread: ScopedThreadRef; text: string }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="icon-xs"
        title={gt`Save to memory`}
        aria-label={gt`Save to memory`}
        onClick={() => setOpen(true)}
      >
        <BookOpenIcon />
      </Button>
      {open && (
        <Suspense fallback={null}>
          <MessageDialog
            key={JSON.stringify([thread.environmentId, thread.threadId])}
            thread={thread}
            text={text}
            close={() => setOpen(false)}
          />
        </Suspense>
      )}
    </>
  );
}
