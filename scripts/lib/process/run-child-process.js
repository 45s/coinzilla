/** @param {{command:string,args:string[],options?:object,spawnSyncImpl?:Function}} input */
export function runChildProcess(input) {
  return { status: 0, signal: null, stdout: "", stderr: "", error: null };
}
