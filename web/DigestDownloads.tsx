import { useRef, useState } from "react";
import { Button, Progress } from "formafui/react";
import { Check, CloudDownload, RefreshCw } from "lucide-react";
import type { Article } from "./common";
import type { Download } from "./offline";
import "./digest.css";

type Batch = {
  total: number;
  completed: number;
  failed: Article[];
  running: boolean;
};

// Freeze the displayed edition when the reader starts a download. Incoming
// articles and searches must not change the queue halfway through.
export function DigestDownloads({
  articles,
  downloads,
  save,
  refresh,
}: {
  articles: Article[];
  downloads: Map<number, Download>;
  save: (article: Article) => Promise<boolean>;
  refresh: () => Promise<void>;
}) {
  const [batch, setBatch] = useState<Batch>();
  const [refreshFailed, setRefreshFailed] = useState(false);
  const busy = useRef(false);
  const missing = articles.filter((a) => !downloads.has(a.id));
  const failed =
    batch?.failed.filter((a) => missing.some((row) => row.id === a.id)) ?? [];
  async function start(queue: Article[]) {
    if (busy.current) return;
    busy.current = true;
    setRefreshFailed(false);
    const pending = failed.filter((a) => !queue.some((row) => row.id === a.id));
    const total = queue.length;
    let completed = 0;
    setBatch({ total, completed, failed: [...pending], running: true });
    // Each story can already fetch three photos concurrently.
    for (const article of queue) {
      if (!(await save(article))) pending.push(article);
      setBatch({
        total,
        completed: ++completed,
        failed: [...pending],
        running: true,
      });
    }
    try {
      await refresh();
    } catch {
      setRefreshFailed(true);
    } finally {
      busy.current = false;
      setBatch({ total, completed, failed: pending, running: false });
    }
  }
  if (!articles.length && !batch?.running) return null;
  return (
    <div className="digest-downloads">
      <div className="digest-status" role="status">
        {batch?.running && !batch.total ? (
          <span>Checking downloads…</span>
        ) : batch?.running ? (
          <>
            <span>
              Saving digest · {batch.completed} of {batch.total}
            </span>
            <Progress
              size="sm"
              max={batch.total}
              value={batch.completed}
              aria-label="Digest download"
            />
          </>
        ) : refreshFailed ? (
          <Button variant="secondary" size="sm" onClick={() => void start([])}>
            Retry checking downloads
          </Button>
        ) : missing.length ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void start(missing)}
          >
            <CloudDownload />
            Save digest offline ({missing.length})
          </Button>
        ) : (
          <span>
            <Check />
            Digest saved offline
          </span>
        )}
      </div>
      {!batch?.running && failed.length > 0 && (
        <div className="digest-failures">
          <strong>
            Couldn’t save {failed.length}{" "}
            {failed.length === 1 ? "article" : "articles"}
          </strong>
          {failed.map((a) => (
            <div key={a.id}>
              <span className="truncate">{a.title}</span>
              <Button
                variant="ghost"
                size="sm"
                aria-label={"Retry " + a.title}
                onClick={() => void start([a])}
              >
                <RefreshCw />
                Retry
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
