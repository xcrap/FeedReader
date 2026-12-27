import type { Revisions } from "../src/revisions";
import { api, type Feed, type Library } from "./common";

type Status = {
  revisions?: Revisions;
  busy: boolean;
  offline?: boolean;
  feeds?: Feed[];
};

export type Update = Status & { library?: Library };

// The worker only constructs a private offline library for /api/library.
// A status check cannot substitute for that snapshot when we go offline.
export async function pollLibrary(previous?: Revisions): Promise<Update> {
  if (previous) {
    try {
      const status = await api<Status>("status?feeds=" + previous.feeds);
      if (status.revisions?.library === previous.library) return status;
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
  }
  const { revisions, offline, busy, feeds, articles } = await api<
    Library & Status
  >("library");
  return { revisions, offline, busy, library: { feeds, articles, busy } };
}
