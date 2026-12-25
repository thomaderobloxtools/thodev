export function createDownloadRequestSignal(parentSignal = null, timeoutMs = 60000) {
  const controller = new AbortController();
  const forwardAbort = () => {
    if (parentSignal?.reason === undefined) controller.abort();
    else controller.abort(parentSignal.reason);
  };

  if (parentSignal?.aborted) {
    forwardAbort();
  } else {
    parentSignal?.addEventListener('abort', forwardAbort, { once: true });
  }

  const timeoutError = new Error('The attachment download timed out.');
  timeoutError.name = 'TimeoutError';
  const timeout = setTimeout(() => controller.abort(timeoutError), timeoutMs);

  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timeout);
      parentSignal?.removeEventListener('abort', forwardAbort);
    }
  };
}
