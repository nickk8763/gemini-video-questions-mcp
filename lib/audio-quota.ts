import { getAudioLimits } from "./config";
import { ConcurrencyGate, SlidingWindowLimiter } from "./rate-limit";

const limits = getAudioLimits();

/** Cota de GERAÇÕES (ferramenta + regeneração pelo link) e concorrência, compartilhadas por instância. */
export const audioHourly = new SlidingWindowLimiter(limits.audioPerHour, 60 * 60 * 1000);
export const audioGate = new ConcurrencyGate(limits.maxConcurrent);
