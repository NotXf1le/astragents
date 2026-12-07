import {useEffect,useRef,useState} from 'react';
import type {WebResearchPort,WebResearchState} from './WebResearchWorkspace';

export function fundingSettingsStatus(data:WebResearchState|null){
  if(!data)return {label:'Checking connection',description:'Loading your research funding.',canConnect:false,canRemove:false,activePersonal:false};
  const activePersonal=data.jobs.some(job=>job.funding==='BYOK'&&(job.phase==='QUEUED'||job.phase==='RUNNING'));
  return {
    label:data.byokConfigured?'Connected':data.byokAvailable?'Not connected':'Unavailable',
    description:data.byokConfigured?(data.personalReady===false?'Your key is stored, but personal API investigations are temporarily unavailable.':'A personal OpenAI API key is stored for this account.'):data.byokAvailable?(data.personalReady===false?'You can connect a key now, but personal API investigations are temporarily unavailable.':''):'Personal API funding is unavailable right now.',
    canConnect:data.byokAvailable&&!data.byokConfigured,
    canRemove:data.byokConfigured,
    activePersonal,
  };
}

export function ResearchFundingSettings({port,onChange}:{port:WebResearchPort;onChange?:()=>void}){
  const [data,setData]=useState<WebResearchState|null>(null);
  const [busy,setBusy]=useState(false);
  const [refreshing,setRefreshing]=useState(true);
  const [stale,setStale]=useState(true);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [confirmRemove,setConfirmRemove]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  const refreshGeneration=useRef(0);
  const inFlight=useRef(false);
  const current=useRef(false);
  const refresh=async(signal?:AbortSignal)=>{
    const generation=++refreshGeneration.current;
    setRefreshing(true);
    try{const next=await port.load(signal);if(current.current&&generation===refreshGeneration.current&&!signal?.aborted){setData(next);setStale(false);setError('');}}
    catch{if(current.current&&generation===refreshGeneration.current&&!signal?.aborted){setStale(true);setError('Funding status could not be refreshed. Try again.');}}
    finally{if(current.current&&generation===refreshGeneration.current&&!signal?.aborted)setRefreshing(false);}
  };
  useEffect(()=>{current.current=true;const controller=new AbortController();void refresh(controller.signal);return()=>{current.current=false;refreshGeneration.current++;controller.abort();};},[port]);
  const mutate=async(operation:()=>Promise<void>,success:string,failure:string)=>{
    if(inFlight.current||refreshing||stale)return;
    inFlight.current=true;setBusy(true);setError('');setNotice('');
    try{await operation();onChange?.();if(current.current){setConfirmRemove(false);setNotice(success);await refresh();}}
    catch{onChange?.();if(current.current){setNotice('');await refresh();setError(failure);}}
    finally{inFlight.current=false;if(current.current)setBusy(false);}
  };
  const status=fundingSettingsStatus(data);
  return <div className="settings-funding" aria-label="Research funding settings">
    <section className="settings-funding-credit">
      <div><h3>Astragents credits</h3><p>One credit per admitted investigation.</p></div>
      <div className="settings-funding-balance"><strong>{stale?'—':data?.balance??'—'}</strong><span>available</span></div>
    </section>
    <details className="settings-funding-policy"><summary>Cancellation and refunds</summary><div><p>If a credit-funded investigation is cancelled or fails before the first model call is reserved, any unused credit is returned. Later refunds depend on the recorded outcome; partial results do not guarantee a refund.</p><p>OpenAI may charge for personal API requests already submitted. Astragents credits are not used.</p><p>Find the actual credit outcome in Research → Past investigations.</p></div></details>
    <section className="settings-funding-key">
      <header className="settings-funding-key-heading"><div><h3>Personal OpenAI API key</h3><p>Use your own API balance instead of research credits.</p></div><span className={'settings-key-status'+(data?.byokConfigured?' connected':'')}>{stale&&data?'Status unconfirmed':status.label}</span></header>
      {status.description&&<p>{status.description}</p>}
      {refreshing&&<p role="status">Checking funding status…</p>}
      {!refreshing&&error&&<div role="alert" className="settings-funding-error">{error}</div>}
      {notice&&<p role="status" className="settings-funding-notice">{notice}</p>}
      {data&&status.canConnect&&!refreshing&&!stale&&<form className="settings-funding-form" onSubmit={event=>{event.preventDefault();const key=input.current?.value.trim()??'';if(input.current)input.current.value='';if(key)void mutate(()=>port.connectKey(key),'API key connected. Select Personal API in Research when starting.','Could not connect the key. Verify it and try again.');}}>
        <label htmlFor="settings-openai-key">OpenAI API key</label>
        <input id="settings-openai-key" ref={input} type="password" autoComplete="off" spellCheck={false} maxLength={503} placeholder="sk-…" required disabled={busy}/>
        <div className="settings-funding-form-actions"><button type="submit" className="primary-button" disabled={busy}>{busy?'Connecting…':'Connect key'}</button><a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">Get an API key</a></div>
      </form>}
      {status.canRemove&&!refreshing&&!stale&&<div className="settings-funding-remove">
        {confirmRemove?<div role="group" aria-label="Confirm API key removal"><p><strong>Remove your API key?</strong> {status.activePersonal?'This may interrupt your current personal API investigation.':'You can reconnect a key at any time.'}</p><div className="settings-funding-form-actions"><button type="button" className="settings-key-remove" disabled={busy} onClick={()=>void mutate(()=>port.removeKey(),'API key removed. Credit-funded research is still available when enabled.','Could not remove the API key. Try again.')}>{busy?'Removing…':'Remove key'}</button><button type="button" className="secondary-button" disabled={busy} onClick={()=>setConfirmRemove(false)}>Keep key</button></div></div>:<button type="button" className="settings-key-remove" disabled={busy} onClick={()=>setConfirmRemove(true)}>Remove key</button>}
      </div>}
      {error&&<button type="button" className="secondary-button" disabled={refreshing||busy} onClick={()=>void refresh()}>Refresh status</button>}
      <p className="settings-funding-privacy">The key is kept in your account's encrypted credential store and is not displayed again. Personal API usage is billed by OpenAI; Astragents credits are not used.</p>
    </section>
  </div>;
}
