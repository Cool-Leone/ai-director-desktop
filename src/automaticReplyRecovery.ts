export const recoveryStopped = (error: unknown) => /已停止|停止未确认|__AUTO_DRAFT_STOPPED__|项目已关闭/.test(String(error));

export function retryableReplyRead(error: unknown) {
  if (recoveryStopped(error)) return false;
  const text = String(error);
  if (/未发送|尚未发送|未找到.*原.*请求|不属于|不匹配|其他消息|后续消息|重新登录|请先登录/.test(text)) return false;
  return /读取异常|读取失败|读取原回复|连接中断|连接.*断开|拒绝访问|os error 5|超时|timeout|network|websocket|connection|ECONN|CDP/i.test(text);
}

export async function recoveryDelay(milliseconds: number, check: () => void) {
  for (let elapsed = 0; elapsed < milliseconds; elapsed += 100) {
    check();
    await new Promise(resolve => setTimeout(resolve, Math.min(100, milliseconds - elapsed)));
  }
  check();
}

export const automaticRecoveryAttempts = 2;

export async function readReplyWithRecovery<T>(options: {
  read: (resume: boolean) => Promise<T>;
  check: () => void;
  progress: (message: string) => void | Promise<void>;
  wait?: (milliseconds: number, check: () => void) => Promise<void>;
}) {
  for (let attempt = 0; ; attempt++) {
    options.check();
    try {
      const result = await options.read(attempt > 0);
      options.check();
      return result;
    } catch (error) {
      options.check();
      if (attempt >= automaticRecoveryAttempts || !retryableReplyRead(error)) throw error;
      await options.progress(`读取异常，正在恢复原回复（${attempt + 1}/${automaticRecoveryAttempts}）…`);
      await (options.wait ?? recoveryDelay)(1000 * (attempt + 1), options.check);
    }
  }
}
