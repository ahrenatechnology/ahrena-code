// The time a tool-call hook's guard may take on its own reads. A person's wait on a card is not
// counted: the hook's long timeout is for that wait alone.

type Ask<Args extends ReadonlyArray<unknown>, Answer> = (...args: Args) => Promise<Answer>;

export type GuardDeadline = <Verdict, Args extends ReadonlyArray<unknown>, Answer>(
  evaluate: (ask: Ask<Args, Answer | undefined> | undefined) => Promise<Verdict>,
  askPerson: Ask<Args, Answer | undefined> | undefined,
  expired: () => Verdict,
) => Promise<Verdict>;

/**
 * One per session query. While any card is open nothing expires, because a second held call queues
 * behind it, and each call still pending gets the whole budget again when the card closes. A call
 * that expired resolves to `expired` and raises no card afterwards.
 */
export function makeGuardDeadline(budgetMs: number): GuardDeadline {
  let openCards = 0;
  const pending = new Set<() => void>();

  return <Verdict, Args extends ReadonlyArray<unknown>, Answer>(
    evaluate: (ask: Ask<Args, Answer | undefined> | undefined) => Promise<Verdict>,
    askPerson: Ask<Args, Answer | undefined> | undefined,
    expired: () => Verdict,
  ): Promise<Verdict> => {
    let isExpired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let restart = () => {};
    const expiry = new Promise<Verdict>((resolve) => {
      restart = () => {
        clearTimeout(timer);
        // oxlint-disable-next-line effecttsgo/global-timers -- A promise-based tool-call hook, outside any fiber.
        timer = setTimeout(() => {
          if (openCards > 0) return;
          isExpired = true;
          resolve(expired());
        }, budgetMs);
      };
    });
    const ask =
      askPerson &&
      (async (...args: Args) => {
        if (isExpired) return undefined;
        openCards += 1;
        try {
          return await askPerson(...args);
        } finally {
          openCards -= 1;
          for (const again of pending) again();
        }
      });
    pending.add(restart);
    restart();
    return Promise.race([evaluate(ask), expiry]).finally(() => {
      clearTimeout(timer);
      pending.delete(restart);
    });
  };
}
