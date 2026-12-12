// Stand-alone extension for configurations A and B: only the client-side rate limiter, nothing else.
import { installThrottle } from "./throttle.ts";
export default function throttleOnly(pi: any) { installThrottle(pi); }
