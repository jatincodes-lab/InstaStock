import { useEffect, useRef, useState } from "react";
import { createAuthClient, type PlatformAdminWorkspace as Workspace, type PlanTier } from "./lib/auth.mjs";
import { Button } from "./components/ui/button";
import { useConfirmDialog } from "./components/ConfirmDialog";

const auth=createAuthClient();
export const reports=["Analytics","Invitations","Subscriptions","Activity Logs","Background Jobs","Admin Users","Security"] as const;
const tabs=["Overview","Members","Usage","Subscription","Billing","Activity","Security","Settings","Danger Zone"];
const options={
  status:["All statuses","active","suspended","closed"],plan:["All plans","free","starter","business"],
  payment:["Any payment","paid","created","refunded"],idle:["No activity filter","30","90"],
  usage:["Any usage","full"],sort:["Newest first","oldest","name"]
};
const labels:Record<string,string>={suspended:"Inactive",closed:"Archived or closed",created:"Pending",full:"Team limit reached",oldest:"Oldest first",name:"Name A–Z"};
export function DirectoryFilters({filters,change}:{filters:Record<string,string>;change:(f:Record<string,string>)=>void}) {
  const [message,setMessage]=useState("");
  return <details className="pa-filters"><summary>Filters & sorting</summary><div>
    {Object.entries(options).map(([key,values])=><label key={key}>{key}<select value={filters[key]||""} onChange={e=>change({...filters,[key]:e.target.value})}>{values.map((v,i)=><option key={v} value={i?v:""}>{labels[v] || (key==="idle" && i ? v+" days without activity":v)}</option>)}</select></label>)}
    {["from","to"].map(k=><label key={k}>{k} (UTC)<input type="date" value={filters[k]||""} onChange={e=>change({...filters,[k]:e.target.value})}/></label>)}
    <Button onClick={()=>change({})}>Clear</Button>
    <Button variant="outline" onClick={()=>{try{localStorage.setItem("pa-filters",JSON.stringify(filters));setMessage("Saved on this device")}catch{setMessage("Could not save")}}}>Save filters</Button>
    <Button variant="outline" onClick={()=>{try{const f=localStorage.getItem("pa-filters");if(f)change(JSON.parse(f));else setMessage("No saved filters")}catch{setMessage("Could not load")}}}>Load filters</Button>
    <span role="status">{message}</span></div></details>
}

function cell(value:unknown){
  if(value==null)return "—";
  if(typeof value==="object")return JSON.stringify(value);
  if(typeof value==="string" && /^\d{4}-\d\d-\d\dT/.test(value))return new Date(value).toLocaleString("en-IN");
  return String(value);
}
export function Report({name,workspace="",reload=0}:{name:string;workspace?:string;reload?:number}){
  const [offset,page]=useState(0);
  const [rows,set]=useState<Record<string,unknown>[]|null>(null);
  const [error,fail]=useState(false);
  useEffect(()=>{
    const c=new AbortController();set(null);fail(false);
    auth.platformReport(name,offset,workspace,c.signal).then(data=>{if(!c.signal.aborted)set(data)}).catch(()=>{if(!c.signal.aborted)fail(true)});
    return ()=>c.abort();
  },[name,workspace,offset,reload]);
  if(error)return <p role="alert">Could not load {name}. Refresh or check your access.</p>;
  if(!rows)return <p role="status">Loading {name}…</p>;
  const keys=Object.keys(rows[0]||{});
  return <section className="platform-admin-card platform-admin-table-wrap">
    {rows.length?<table><thead><tr>{keys.map(k=><th key={k}>{k.replaceAll("_"," ")}</th>)}</tr></thead><tbody>{rows.slice(0,25).map((row,i)=><tr key={i}>{keys.map(k=><td key={k}><span className="platform-admin-cell-label">{k.replaceAll("_"," ")}</span>{cell(row[k])}</td>)}</tr>)}</tbody></table>:<p className="platform-admin-empty">No records found.</p>}
    {(offset>0||rows.length>25)&&<nav className="platform-admin-pagination"><Button disabled={!offset} onClick={()=>page(offset-25)}>Previous</Button><Button disabled={rows.length<=25} onClick={()=>page(offset+25)}>Next</Button></nav>}
  </section>
}

export function WorkspaceDetails({w,plan,close,updated,initial}:{w:Workspace;plan?:PlanTier;close:()=>void;updated:(message:string)=>void;initial:string}){
  const ref=useRef<HTMLDialogElement>(null);
  const [tab,select]=useState(initial);
  const [reason,write]=useState("");
  const [error,fail]=useState("");
  const [busy,save]=useState(false);
  const {confirm}=useConfirmDialog();
  useEffect(()=>{const el=ref.current!;el.showModal();return ()=>el.close()},[]);
  async function apply(status:string,label:string){
    const dialog=ref.current!;
    dialog.close();
    const ok=await confirm({title:label+"?",message:w.name+" · "+reason.trim(),confirmLabel:label});
    if(!dialog.isConnected)return;
    dialog.showModal();
    if(!ok)return;
    save(true);fail("");
    try{await auth.platformAdminSetWorkspaceStatus(w.id,status,reason.trim());updated("Workspace status updated.")}
    catch{fail("Could not update the workspace. Check your access and try again.")}
    finally{save(false)}
  }
  const actions=w.archivedFrom?[["restore","Restore as "+(w.archivedFrom==="active"?"active":"inactive")]]:w.status==="closed"?[]:[w.status==="active"?["suspended","Make inactive"]:["active","Reactivate"],["archive","Archive"]];
  const usage=w.usage;
  return <dialog className="pa-detail" ref={ref} aria-label="Workspace details" onCancel={e=>{e.preventDefault();if(!busy)close()}}>
    <Button variant="outline" disabled={busy} onClick={close} style={{float:"right"}}>Close</Button><h2>{w.name}</h2><small>{w.id}</small>
    <nav>{tabs.map(t=><Button variant={tab===t?"default":"ghost"} disabled={busy} key={t} onClick={()=>select(t)}>{t}</Button>)}</nav>
    {tab==="Overview"?<dl className="platform-admin-distribution">{Object.entries({Owner:w.ownerEmail,Plan:w.plan,Status:w.archivedFrom?"Archived":w.status,Created:w.createdAt}).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{cell(v)}</dd></div>)}</dl>:
    tab==="Usage"?<dl className="platform-admin-distribution">{[["Members and pending invites",usage.activeMembers,plan?.teamMembers],["Products",usage.activeProducts,plan?.activeProducts],["Branches",usage.activeBranches,plan?.branches],["Warehouses",usage.activeWarehouses,plan?.warehouses],["Monthly invoices",usage.invoicesThisMonth,plan?.monthlyInvoices]].map(([k,v,l])=><div key={k}><dt>{k}</dt><dd>{v} / {l??"Unlimited"}</dd></div>)}<div><dt>Storage</dt><dd>Not metered</dd></div></dl>:
    tab==="Danger Zone"?<section><h3>Workspace access</h3>{actions.length?<><p>Deactivation and archiving block all members from this workspace. Data and billing periods are retained.</p><label>Reason for change<textarea maxLength={500} value={reason} onChange={e=>write(e.target.value)} disabled={busy}/></label>{actions.map(([id,label])=><Button key={id} disabled={busy||!reason.trim()} onClick={()=>void apply(id,label)}>{label}</Button>)}{error&&<p role="alert">{error}</p>}</>:<p>This workspace is permanently closed.</p>}</section>:
    <Report key={tab} name={tab} workspace={w.id}/>}
  </dialog>
}
