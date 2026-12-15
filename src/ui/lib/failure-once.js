// Something retried again and again (a save after every change) tells its failure once, until it works again.
export function failureOnce(tell) {
  let told = false;
  return {
    fail(error) { if (!told) { told = true; tell(error); } },
    ok() { told = false; }
  };
}
