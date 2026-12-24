import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as NodeBuffer from "node:buffer";

export interface CollectedUint8StreamText {
  readonly text: string;
  readonly truncated: boolean;
  readonly bytes: number;
  readonly invalidUtf8: boolean;
}

export const decodeUtf8 = (
  bytes: Uint8Array,
): Pick<CollectedUint8StreamText, "text" | "invalidUtf8"> => ({
  text: Buffer.from(bytes).toString("utf8"),
  invalidUtf8: !NodeBuffer.isUtf8(bytes),
});

/** `bytes` as text without the character its end cuts in two, or as `decodeUtf8` reads it. */
const decodeCutUtf8 = (bytes: Uint8Array): ReturnType<typeof decodeUtf8> => {
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    return { text: decoder.decode(bytes, { stream: true }), invalidUtf8: false };
  } catch {
    return decodeUtf8(bytes);
  }
};

interface CollectState {
  chunks: Uint8Array[];
  readonly bytes: number;
  readonly truncated: boolean;
}

interface CollectUint8StreamInput<E> {
  readonly stream: Stream.Stream<Uint8Array, E>;
  readonly maxBytes?: number | undefined;
}

export const collectUint8StreamChunks = <E>(input: CollectUint8StreamInput<E>) => {
  const maxBytes = input.maxBytes ?? Number.POSITIVE_INFINITY;

  return input.stream.pipe(
    Stream.runFold(
      (): CollectState => ({
        chunks: [],
        bytes: 0,
        truncated: false,
      }),
      (state, chunk): CollectState => {
        // Keep draining after truncation; killing a child on Windows can invoke expensive taskkill.
        if (state.truncated) {
          return state;
        }

        const remainingBytes = maxBytes - state.bytes;
        if (remainingBytes <= 0) {
          return {
            ...state,
            truncated: true,
          };
        }

        const nextChunk =
          chunk.byteLength > remainingBytes ? chunk.slice(0, remainingBytes) : chunk;
        state.chunks.push(nextChunk);
        const bytes = state.bytes + nextChunk.byteLength;
        const truncated = chunk.byteLength > remainingBytes;

        return {
          chunks: state.chunks,
          bytes,
          truncated,
        };
      },
    ),
  );
};

export const collectUint8StreamText = <E>(
  input: CollectUint8StreamInput<E> & {
    readonly truncatedMarker?: string | null | undefined;
    readonly dropCutCharacter?: boolean | undefined;
  },
): Effect.Effect<CollectedUint8StreamText, E> =>
  collectUint8StreamChunks(input).pipe(
    Effect.map(({ chunks, bytes, truncated }) => {
      const decode = truncated && input.dropCutCharacter ? decodeCutUtf8 : decodeUtf8;
      const decoded = decode(Buffer.concat(chunks, bytes));
      const marker = input.truncatedMarker ?? "";
      return {
        text: truncated ? decoded.text + marker : decoded.text,
        bytes,
        truncated,
        invalidUtf8: decoded.invalidUtf8,
      };
    }),
  );
