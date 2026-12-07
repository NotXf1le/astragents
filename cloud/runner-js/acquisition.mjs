import configured from '../../resources/pipeline/config/live_filter.json' with {type:'json'};
import {dayWindows} from './provider-boundaries.mjs';
import {validateAlertIdentity} from './alert-identity.mjs';
import {detectionRow} from './detection-quality.mjs';

// Private refill acquisition: the result retains every scanned response for
// source-snapshot replay, not just the winning alert.
export async function acquireTrigger(provider,{excludedTriggerCandids=[],now=Date.now()/86400000+2440587.5,signal,lookbackDays=configured.window_days??0.99}={}){
  const excluded=new Set(excludedTriggerCandids),scanWindows=[];
  const post=configured.post_filters??{};
  for(const [start,end] of dayWindows(lookbackDays,0.05,now)){
    signal?.throwIfAborted();
    const alerts=await provider.getAlerts({start_jd:start,end_jd:end,...configured.filters});
    signal?.throwIfAborted();
    let selected=null;
    for(const alert of alerts){
      let candid,jd;
      try{
        candid=validateAlertIdentity(alert,alert.objectId);jd=Number(alert.candidate.jd);
        if(excluded.has(candid)||!Number.isFinite(jd))continue;
        if(Number(alert.candidate.ndethist||0)<Number(post.minimum_ndethist??0))continue;
        if(post.require_valid_current_alert&&!detectionRow(alert.candidate,{candid}).valid_alert_positive_detection)continue;
        if(post.max_candidate_age_days!==undefined&&now-jd>Number(post.max_candidate_age_days))continue;
      }catch{continue;}
      if(selected===null||jd>Number(selected.candidate.jd)||(jd===Number(selected.candidate.jd)&&BigInt(candid)>BigInt(selected.candid)))selected=alert;
    }
    scanWindows.push({start_jd:start,end_jd:end,alerts,provider_alert_count:alerts.length,capture_scope:'complete'});
    if(selected)return {alert:selected,queryStart:start,queryEnd:end,scanWindows};
  }
  throw new Error('NO_ELIGIBLE_CANDIDATE');
}
