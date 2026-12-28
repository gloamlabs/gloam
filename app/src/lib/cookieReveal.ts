import { CONSENT_KEY } from "./consent";

/**
 * The banner is in the server HTML with `hidden`, and this script right after
 * it shows it when this browser has made no choice yet (and is not recording
 * the demo), so it appears with the first paint instead of after the app's
 * JavaScript runs: on an app page it was the slowest paint, about 4 s on a
 * throttled phone. React takes over from there.
 */
export const REVEAL_SCRIPT = `(function(){try{var v=localStorage.getItem('${CONSENT_KEY}');if(v==='all'||v==='essential')return;if(/[?&]demo=1/.test(location.search)||sessionStorage.getItem('gloam_demo')==='1')return;var el=document.getElementById('gl-cookie');if(el)el.hidden=false}catch(e){}})()`;
