const buildInfo={
  version:__HAPPYLOG_VERSION__,
  releaseDate:__HAPPYLOG_RELEASE_DATE__,
  commit:__HAPPYLOG_COMMIT__
}

export const initialAppInfo=Object.freeze({...buildInfo})

export async function readAppInfo(){
  let version=buildInfo.version
  try{
    const installed=await window.__TAURI__?.app?.getVersion?.()
    if(installed)version=installed
  }catch{}
  return {...buildInfo,version}
}
