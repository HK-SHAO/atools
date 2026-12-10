export function yieldTask(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const channel = new MessageChannel();
    const close = () => {
      signal?.removeEventListener("abort", abort);
      channel.port1.close();
      channel.port2.close();
    };
    const abort = () => {
      close();
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
    channel.port2.onmessage = () => {
      close();
      resolve();
    };
    channel.port1.postMessage(0);
  });
}
