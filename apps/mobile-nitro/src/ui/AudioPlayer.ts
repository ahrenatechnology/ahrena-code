import { AudioPlayer, type AudioPlayerStatus } from "app-ahrenauikit";

export type { AudioPlayerStatus };

export function createAudioPlayer(): AudioPlayer {
  return new AudioPlayer();
}
