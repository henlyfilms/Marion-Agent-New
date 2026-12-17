let active = 0;

export function beginOllamaUse(): () => void {
  let open = true;
  active += 1;
  return () => {
    if (open) active -= 1;
    open = false;
  };
}

export function ollamaInUse(): boolean {
  return active > 0;
}
