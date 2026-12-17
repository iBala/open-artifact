/** Whether the server's AI is on for this person. Asked once per page. */

import { useEffect, useState } from 'react';
import { endpoints, type AiStatus } from '../../api';

let cached: Promise<AiStatus> | null = null;

const OFF: AiStatus = { available: false, usedToday: 0, dailyLimit: 0, admin: false };

export function useAiStatus(): AiStatus {
  const [status, setStatus] = useState<AiStatus>(OFF);
  useEffect(() => {
    cached ??= endpoints.aiStatus().catch(() => OFF);
    let live = true;
    void cached.then((value) => live && setStatus(value));
    return () => {
      live = false;
    };
  }, []);
  return status;
}

/** After the admin changes the settings. */
export function forgetAiStatus(): void {
  cached = null;
}
