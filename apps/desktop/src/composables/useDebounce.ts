import { onScopeDispose, watch, type Ref } from 'vue';

/** 监听 ref 变化并延迟执行回调（默认 300ms）；作用域销毁时清理定时器。 */
export function useDebounce<T>(
  source: Ref<T>,
  callback: (value: T) => void,
  delay = 300,
): void {
  let timer: ReturnType<typeof setTimeout> | undefined;

  watch(source, (value) => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = undefined;
      callback(value);
    }, delay);
  });

  onScopeDispose(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  });
}
