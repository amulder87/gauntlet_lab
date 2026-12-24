/// <reference path="./core.ts" />
/// <reference path="./engine.ts" />
/// <reference path="./optimizer.ts" />
namespace GauntletWeb {
  const STORAGE_KEY = "gauntlet-lab-web-current-v3";
  const HELP_DISMISSED_KEY = "gauntlet-lab-web-help-dismissed-v1";
  const VERSION = "0.2.2";
  let factoryDoc: Gauntlet.ConfigDocument;
  let factoryState: Gauntlet.AppState;
  let state: Gauntlet.AppState;
  let selectedProfile = "Me";
  let activeTab = "profiles";
  let gameTabVisible = false;
  let helpTabVisible = false;
  let helpReturnTab = "profiles";
  let resultsCounter = 0;
  let running: BrowserSimulationRunner | null = null;
  let debounceTimer: number | undefined;

  interface ResultTabData {
    id: string;
    label: string;
    results: Gauntlet.CandidateResult[];
    snapshot: Gauntlet.AppState;
    selected: number;
  }
  const resultTabs = new Map<string, ResultTabData>();

  function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }
  function qs<T extends Element>(selector: string): T { return document.querySelector(selector) as T; }
  function pct(v: number): string { return `${(100*v).toFixed(1)}%`; }
  function fmt(v: number, digits=2): string { return v.toLocaleString(undefined,{minimumFractionDigits:digits,maximumFractionDigits:digits}); }
  function roundDecimal(v: number, digits=9): number {
    if (!Number.isFinite(v)) return v;
    const scale = 10 ** digits;
    return Math.round((v + Number.EPSILON) * scale) / scale;
  }
  function editableNumber(v: number, digits=9): string { return String(roundDecimal(v,digits)); }
  function formatDuration(seconds: number): string {
    const total = Math.max(0, Math.round(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours > 0) return `${hours}h${minutes}m${secs}s`;
    if (minutes > 0) return `${minutes}m${secs}s`;
    return `${secs}s`;
  }
  function numValue(input: HTMLInputElement, fallback=0): number {
    const v = Number(input.value); return Number.isFinite(v) ? v : fallback;
  }
  function intValue(input: HTMLInputElement, fallback=0): number { return Math.trunc(numValue(input,fallback)); }
  function percentValue(input: HTMLInputElement, fallback=0): number {
    return roundDecimal(Gauntlet.clamp(numValue(input,fallback*100)/100,0,1));
  }

  async function loadConfig(): Promise<void> {
    const response = await fetch("gauntlet_lab_config.default.json", {cache:"no-store"});
    if (!response.ok) throw new Error(`Could not load factory config (${response.status})`);
    factoryDoc = await response.json() as Gauntlet.ConfigDocument;
    factoryState = Gauntlet.deepClone(factoryDoc.defaults);
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      try { state = JSON.parse(stored) as Gauntlet.AppState; }
      catch { state = Gauntlet.deepClone(factoryState); }
    } else state = Gauntlet.deepClone(factoryState);

    // Fill game-model fields introduced in newer config schemas without
    // overwriting existing user-entered values. Missing per-role material-save
    // values are resolved lazily from that row's tier instead of migrated here.
    if (!Number.isFinite(state.game.raw_material_value_divisor)) {
      state.game.raw_material_value_divisor = factoryState.game.raw_material_value_divisor ?? 3;
    }
    if (!Number.isFinite(state.game.lucky_upgrade_chance)) {
      state.game.lucky_upgrade_chance = factoryState.game.lucky_upgrade_chance ?? 0.01;
    }
    // Previously stored game models predate the post-Wave-100 easing settings.
    // Keep custom early scaling intact and supply only the missing new defaults.
    if (!Number.isFinite(state.game.health_easing_wave)) {
      state.game.health_easing_wave = factoryState.game.health_easing_wave;
    }
    if (!Number.isFinite(state.game.health_late_growth)) {
      state.game.health_late_growth = factoryState.game.health_late_growth;
    }
    if (!Number.isFinite(state.game.health_late_milestone_mult)) {
      state.game.health_late_milestone_mult = factoryState.game.health_late_milestone_mult;
    }
    const legacyGame = state.game as Gauntlet.GameConfig & {gather_time_min?: number; gather_time_max?: number; fortress_speedup?: number; incoming_constant?: number; outgoing_constant?: number};
    if (!Number.isFinite(state.game.action_time_min)) {
      state.game.action_time_min = Number.isFinite(legacyGame.gather_time_min) ? legacyGame.gather_time_min! : (factoryState.game.action_time_min ?? 2.0);
    }
    if (!Number.isFinite(state.game.action_time_max)) {
      state.game.action_time_max = Number.isFinite(legacyGame.gather_time_max) ? legacyGame.gather_time_max! : (factoryState.game.action_time_max ?? 10.0);
    }

    // Profiles saved before fortress_speedup existed stored the already-sped-up
    // fortress action times (0.2–1.0s). Convert those once to the normal-world
    // times shown in the UI. The missing field is the migration marker, so this
    // cannot repeat after the converted state is saved.
    const needsActionTimeScaleMigration = !Number.isFinite(legacyGame.fortress_speedup);
    const legacyActionTimeScale = 10;
    const defaultFortressSpeedup = factoryState.game.fortress_speedup ?? 10;
    if (needsActionTimeScaleMigration) {
      for (const profile of Object.values(state.profiles)) {
        for (const role of Gauntlet.ROLES) {
          const rs = profile.role_stats[role];
          if (Number.isFinite(rs.gather_time) && rs.gather_time <= 1) rs.gather_time = roundDecimal(rs.gather_time * legacyActionTimeScale, 3);
          if (Number.isFinite(rs.process_time) && rs.process_time <= 1) rs.process_time = roundDecimal(rs.process_time * legacyActionTimeScale, 3);
        }
      }
      if (Number.isFinite(state.game.action_time_min) && state.game.action_time_min <= 1) state.game.action_time_min = roundDecimal(state.game.action_time_min * legacyActionTimeScale, 3);
      if (Number.isFinite(state.game.action_time_max) && state.game.action_time_max <= 1) state.game.action_time_max = roundDecimal(state.game.action_time_max * legacyActionTimeScale, 3);
    }
    state.game.fortress_speedup = Number.isFinite(legacyGame.fortress_speedup) && legacyGame.fortress_speedup! > 0
      ? legacyGame.fortress_speedup!
      : defaultFortressSpeedup;
    // Retired incoming/outgoing mitigation settings are discarded rather than
    // mapped to the new shared constant. Only explicitly saved values for the
    // new field are retained; otherwise use the factory default.
    if (!Number.isFinite(state.game.mitigation_constant)) {
      state.game.mitigation_constant = factoryState.game.mitigation_constant;
    }
    if (!Number.isFinite(state.game.player_defense_factor)) {
      state.game.player_defense_factor = factoryState.game.player_defense_factor;
    }
    delete legacyGame.incoming_constant;
    delete legacyGame.outgoing_constant;
    delete legacyGame.gather_time_min;
    delete legacyGame.gather_time_max;

    // Named run-size presets are application defaults, not user-authored data.
    // Keep them current when the app ships updated preset definitions.
    state.settings.run_presets = Gauntlet.deepClone(factoryState.settings.run_presets);

    clampProfilesToGameModel();
    ensureFixedProfilesFirst();
    Gauntlet.cloneFromMe(state);
    // v0.2 gives the rankings enough room for the usual 12 finalists while
    // keeping a six-wave detail distribution visible below. Preserve any
    // splitter position the user has actually customized.
    if (Math.abs((state.settings.results_top_ratio ?? 0.34) - 0.34) < 1e-9) {
      state.settings.results_top_ratio = 0.44;
    }
    applyAllSplitRatios();
    saveStateNow();
  }

  function saveStateNow(): void {
    Gauntlet.cloneFromMe(state);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }
  function saveStateDebounced(): void {
    if (debounceTimer !== undefined) clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(saveStateNow, 120);
  }

  function setStatus(text: string, current?: number, total?: number): void {
    qs<HTMLElement>("#status-text").textContent = text;
    const p = qs<HTMLProgressElement>("#progress");
    if (current === undefined || total === undefined) { p.max = 1; p.value = 0; }
    else { p.max = Math.max(1,total); p.value = current; }
  }

  function buildMenus(): void {
    const fileButton = qs<HTMLButtonElement>("#file-menu-button");
    const helpButton = qs<HTMLButtonElement>("#help-menu-button");
    const fileMenu = qs<HTMLElement>("#file-menu");
    const helpMenu = qs<HTMLElement>("#help-menu");
    const toggle = (menu: HTMLElement) => {
      const show = menu.hidden;
      fileMenu.hidden = true; helpMenu.hidden = true;
      menu.hidden = !show;
    };
    fileButton.onclick = e => { e.stopPropagation(); toggle(fileMenu); };
    helpButton.onclick = e => { e.stopPropagation(); toggle(helpMenu); };
    document.addEventListener("click",()=>{fileMenu.hidden=true;helpMenu.hidden=true;});
    qs<HTMLButtonElement>("#restore-all").onclick = () => {
      if (!confirm("Restore every profile, party slot, optimizer setting and game constant to factory defaults?")) return;
      state = Gauntlet.deepClone(factoryState); Gauntlet.cloneFromMe(state); saveStateNow(); selectedProfile="Me";
      renderProfiles(); renderExperiment(); if (gameTabVisible) renderGameModel(); setStatus("Restored factory defaults");
    };
    qs<HTMLButtonElement>("#show-game-model").onclick = () => showGameModel();
    const userGuideButton = document.querySelector<HTMLButtonElement>("#user-guide");
    if (userGuideButton) userGuideButton.onclick = () => showHelp();
    qs<HTMLButtonElement>("#about").onclick = () => alert(`Gauntlet Lab Web ${VERSION}\n\nMonte Carlo raid composition and Fortify XP optimizer.\nAll simulations and profile data stay in your browser.`);
  }

  function addTabButton(id: string, label: string, insertBeforeResults=false, onClose?:()=>void): HTMLButtonElement {
    let btn = document.querySelector<HTMLButtonElement>(`.tab-button[data-tab="${id}"]`);
    if (btn) return btn;

    const item=el("div",onClose?"tab-item closable":"tab-item");
    item.dataset.tab=id;
    btn=el("button","tab-button",label);
    btn.dataset.tab=id;
    btn.onclick=()=>selectTab(id);
    item.appendChild(btn);

    if(onClose){
      const close=el("button","tab-close","×");
      close.type="button";
      close.title=`Close ${label}`;
      close.setAttribute("aria-label",`Close ${label}`);
      close.onclick=e=>{e.stopPropagation();onClose();};
      item.appendChild(close);
    }

    const bar=qs<HTMLElement>("#tabs");
    if (insertBeforeResults) {
      const firstResult=bar.querySelector('.tab-item[data-tab^="results-"]');
      if(firstResult) bar.insertBefore(item,firstResult); else bar.appendChild(item);
    } else bar.appendChild(item);
    return btn;
  }

  function selectTab(id: string): void {
    activeTab=id;
    document.querySelectorAll<HTMLElement>(".tab-panel").forEach(p=>p.hidden=p.dataset.tab!==id);
    document.querySelectorAll<HTMLElement>(".tab-button").forEach(b=>b.classList.toggle("active",b.dataset.tab===id));
    document.querySelectorAll<HTMLElement>(".tab-item").forEach(item=>item.classList.toggle("active",item.dataset.tab===id));
  }

  function renderTabsBase(): void {
    addTabButton("profiles","Profiles"); addTabButton("experiment","Experiment");
    selectTab(activeTab);
  }

  function profileNames(): string[] { return Object.keys(state.profiles); }
  function maxProfileTier(): number { return Math.max(0,state.game.material_values.length-1); }
  function ensureFixedProfilesFirst(): void {
    const names=profileNames();
    const desired=["Me","Clone",...names.filter(name=>name!=="Me"&&name!=="Clone")].filter(name=>state.profiles[name]);
    if(desired.every((name,i)=>name===names[i])&&desired.length===names.length)return;
    const ordered:Record<string,Gauntlet.PlayerProfile>={};
    for(const name of desired)ordered[name]=state.profiles[name];
    state.profiles=ordered;
  }
  function reorderProfile(dragged:string,target:string,before:boolean):void{
    if(dragged==="Me"||dragged==="Clone"||target==="Me"||target==="Clone"||dragged===target)return;
    const names=profileNames().filter(name=>name!==dragged);
    const targetIndex=names.indexOf(target);
    if(targetIndex<0)return;
    names.splice(targetIndex+(before?0:1),0,dragged);
    const ordered:Record<string,Gauntlet.PlayerProfile>={};
    for(const name of names)ordered[name]=state.profiles[name];
    state.profiles=ordered;
    saveStateNow();renderProfiles();renderExperiment();
  }
  function replaceProfilePreservingOrder(oldName:string,newName:string,profile:Gauntlet.PlayerProfile):void{
    const ordered:Record<string,Gauntlet.PlayerProfile>={};
    for(const name of profileNames())ordered[name===oldName?newName:name]=name===oldName?profile:state.profiles[name];
    state.profiles=ordered;
  }
  function clampProfilesToGameModel():void{
    const maxTier=maxProfileTier();
    const actionMin=state.game.action_time_min;
    const actionMax=state.game.action_time_max;
    for(const profile of Object.values(state.profiles)){
      for(const role of Gauntlet.ROLES){
        const rs=profile.role_stats[role];
        rs.tier=Math.max(0,Math.min(maxTier,Math.trunc(rs.tier)));
        rs.gather_time=roundDecimal(Gauntlet.clamp(rs.gather_time,actionMin,actionMax),3);
        rs.process_time=roundDecimal(Gauntlet.clamp(rs.process_time,actionMin,actionMax),3);
      }
    }
  }
  function roleSelect(value: Gauntlet.Role): HTMLSelectElement {
    const s=el("select","input");
    for(const r of Gauntlet.ROLES){const o=el("option") as HTMLOptionElement;o.value=r;o.textContent=r;o.selected=r===value;s.appendChild(o);} return s;
  }

  function renderProfiles(): void {
    const panel=qs<HTMLElement>("#profiles-panel"); panel.innerHTML="";
    const layout=el("div","profiles-layout"); panel.appendChild(layout);
    const sidebar=el("section","profile-sidebar"); layout.appendChild(sidebar);
    sidebar.appendChild(el("h3","section-title","Profiles"));
    const list=el("div","profile-list");list.setAttribute("role","listbox");sidebar.appendChild(list);
    const names=profileNames();
    const clearDropIndicators=()=>list.querySelectorAll(".drop-before,.drop-after").forEach(item=>item.classList.remove("drop-before","drop-after"));
    const focusSelected=()=>requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>(`#profiles-panel .profile-list-item[data-profile-name="${CSS.escape(selectedProfile)}"]`)?.focus({preventScroll:true}));
    names.forEach((name,index)=>{
      const fixed=name==="Me"||name==="Clone";
      const item=el("button",`profile-list-item${name===selectedProfile?" selected":""}${fixed?" fixed":" draggable"}`,name);
      item.type="button";item.dataset.profileName=name;item.setAttribute("role","option");item.setAttribute("aria-selected",String(name===selectedProfile));item.draggable=!fixed;
      item.onclick=()=>{selectedProfile=name;renderProfiles();focusSelected();};
      item.onkeydown=e=>{
        if(e.key!=="ArrowDown"&&e.key!=="ArrowUp"&&e.key!=="Home"&&e.key!=="End")return;
        e.preventDefault();
        let next=index;
        if(e.key==="ArrowDown")next=Math.min(names.length-1,index+1);
        else if(e.key==="ArrowUp")next=Math.max(0,index-1);
        else if(e.key==="Home")next=0;
        else next=names.length-1;
        selectedProfile=names[next];renderProfiles();requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>(`#profiles-panel .profile-list-item[data-profile-name="${CSS.escape(selectedProfile)}"]`)?.focus({preventScroll:true}));
      };
      if(!fixed){
        item.ondragstart=e=>{item.classList.add("dragging");e.dataTransfer?.setData("text/plain",name);if(e.dataTransfer)e.dataTransfer.effectAllowed="move";};
        item.ondragover=e=>{e.preventDefault();clearDropIndicators();const rect=item.getBoundingClientRect();item.classList.add(e.clientY<rect.top+rect.height/2?"drop-before":"drop-after");if(e.dataTransfer)e.dataTransfer.dropEffect="move";};
        item.ondrop=e=>{e.preventDefault();const dragged=e.dataTransfer?.getData("text/plain")||"";const before=item.classList.contains("drop-before");clearDropIndicators();reorderProfile(dragged,name,before);};
        item.ondragend=()=>{item.classList.remove("dragging");clearDropIndicators();};
      }
      list.appendChild(item);
    });
    const newBtn=el("button","secondary","New generic tier…");
    const dupBtn=el("button","secondary","Duplicate selected");
    const delBtn=el("button","secondary","Delete selected");
    sidebar.append(newBtn,dupBtn,delBtn);
    newBtn.onclick=()=>{
      const raw=prompt("Generic tier (0–11):","3"); if(raw===null)return; const tier=Math.trunc(Number(raw));
      if(!Number.isFinite(tier)||tier<0||tier>11){alert("Tier must be 0 through 11.");return;}
      const template=`Generic T${tier}`; if(!factoryState.profiles[template]){alert(`${template} is missing from factory defaults.`);return;}
      let name=template,n=2; while(state.profiles[name]) name=`${template} ${n++}`;
      const p=Gauntlet.deepClone(factoryState.profiles[template]);p.name=name;state.profiles[name]=p;selectedProfile=name;saveStateNow();renderProfiles();renderExperiment();
    };
    dupBtn.onclick=()=>{
      const p=state.profiles[selectedProfile];if(!p)return;let name=`${selectedProfile} copy`,n=2;while(state.profiles[name])name=`${selectedProfile} copy ${n++}`;
      const copy=Gauntlet.deepClone(p);copy.name=name;state.profiles[name]=copy;selectedProfile=name;saveStateNow();renderProfiles();renderExperiment();
    };
    delBtn.onclick=()=>{
      if(selectedProfile==="Me"||selectedProfile==="Clone"){alert("Me and Clone are reserved profiles.");return;}
      if(state.party.some(s=>s.profile_name===selectedProfile)){alert("Change party slots that use this profile before deleting it.");return;}
      if(!confirm(`Delete '${selectedProfile}'?`))return;delete state.profiles[selectedProfile];selectedProfile="Me";saveStateNow();renderProfiles();renderExperiment();
    };

    const profile=state.profiles[selectedProfile]||state.profiles.Me;
    const readonly=selectedProfile==="Clone";
    const editor=el("section","card profile-editor");layout.appendChild(editor);
    const legend=el("div","card-title","Selected profile");editor.appendChild(legend);
    const fields=el("div","profile-fields");editor.appendChild(fields);
    const top=el("div","form-grid top-fields");fields.appendChild(top);
    const nameInput=inputRow(top,"Name",profile.name,"text",readonly);
    const speedInput=inputRow(top,"Movement speed (px/s)",editableNumber(profile.movement_speed),"number",readonly);
    const bagInput=inputRow(top,"Backpack size",String(profile.backpack_size),"number",readonly);
    const autoLabel=el("label","field-label","Autoprocess / autobank");
    const autoSelect=el("select","input") as HTMLSelectElement;
    for (const value of [0,5,15]) {
      const opt=el("option") as HTMLOptionElement;
      opt.value=String(value);opt.textContent=`${value}%`;
      autoSelect.appendChild(opt);
    }
    autoSelect.value=String(Math.round(Gauntlet.autoProcessBankChance(profile)*100));
    autoSelect.disabled=readonly;
    top.append(autoLabel,autoSelect);

    const maxTier=maxProfileTier();
    const actionMin=state.game.action_time_min;
    const actionMax=state.game.action_time_max;
    const table=el("table","stats-table");fields.appendChild(table);
    const head=el("thead");const hr=el("tr");for(const h of ["Role","Tier","Gather sec","Gather success %","Double gather %","Process sec","Process success %","Material save %"]){hr.appendChild(el("th","",h));}head.appendChild(hr);table.appendChild(head);
    const body=el("tbody");table.appendChild(body);
    const roleInputs=new Map<Gauntlet.Role,HTMLInputElement[]>();
    for(const role of Gauntlet.ROLES){
      const rs=profile.role_stats[role];const tr=el("tr");tr.appendChild(el("td","role-name",role));
      const vals=[String(Math.max(0,Math.min(maxTier,Math.trunc(rs.tier)))),editableNumber(Gauntlet.clamp(rs.gather_time,actionMin,actionMax),6),editableNumber(rs.gather_success*100,6),editableNumber(rs.double_gather*100,6),editableNumber(Gauntlet.clamp(rs.process_time,actionMin,actionMax),6),editableNumber(rs.process_success*100,6),editableNumber(Gauntlet.materialSaveChance(rs)*100,6)];
      const arr:HTMLInputElement[]=[];
      vals.forEach((v,i)=>{const td=el("td");const inp=el("input","input compact") as HTMLInputElement;inp.type="number";inp.value=v;inp.disabled=readonly;
        if(i===0){inp.step="1";inp.min="0";inp.max=String(maxTier);}
        else if(i===1||i===4){inp.step="0.01";inp.min=String(actionMin);inp.max=String(actionMax);inp.addEventListener("wheel",e=>{if(document.activeElement!==inp)return;e.preventDefault();if(e.deltaY<0)inp.stepUp();else if(e.deltaY>0)inp.stepDown();},{passive:false});}
        else if(i===2||i===3||i===5||i===6){inp.step="any";inp.min="0";inp.max="100";}
        else inp.step="any";
        td.appendChild(inp);tr.appendChild(td);arr.push(inp);});body.appendChild(tr);roleInputs.set(role,arr);
    }
    const footer=el("div","helper-actions");fields.appendChild(footer);
    const helper=readonly
      ? el("p","muted","Clone is synchronized automatically from Me. All stats match Me except movement speed, which is 90% of Me and rounded to one decimal place.")
      : el("p","muted",`Tier is limited to T0–T${maxTier}. Gather sec and Process sec are limited to ${editableNumber(actionMin)}–${editableNumber(actionMax)}s in 0.01s increments. Action times are entered at normal (out-of-fortress) speed; the simulator divides them by the Fortress speed-up. Percentage fields are limited to 0–100%. Changes are saved in this browser when applied.`);
    footer.appendChild(helper);
    const actions=el("div","actions");footer.appendChild(actions);
    const apply=el("button","primary","Apply profile changes");apply.disabled=readonly;actions.appendChild(apply);
    apply.onclick=()=>{
      try{
        const old=selectedProfile;let newName=nameInput.value.trim();if(!newName)throw new Error("Name cannot be empty");if(newName!==old&&state.profiles[newName])throw new Error("A profile with that name already exists");
        const p=Gauntlet.deepClone(profile);p.name=newName;p.movement_speed=Math.round(numValue(speedInput,p.movement_speed)*10)/10;p.backpack_size=Math.max(1,intValue(bagInput,p.backpack_size));p.auto_process_bank_chance=Number(autoSelect.value)/100;
        for(const role of Gauntlet.ROLES){const a=roleInputs.get(role)!;p.role_stats[role]={tier:Math.max(0,Math.min(maxTier,Math.trunc(numValue(a[0])))),gather_time:roundDecimal(Gauntlet.clamp(numValue(a[1]),actionMin,actionMax),3),gather_success:percentValue(a[2]),double_gather:percentValue(a[3]),process_time:roundDecimal(Gauntlet.clamp(numValue(a[4]),actionMin,actionMax),3),process_success:percentValue(a[5]),material_save:percentValue(a[6])};}
        if(newName!==old){for(const slot of state.party)if(slot.profile_name===old)slot.profile_name=newName;replaceProfilePreservingOrder(old,newName,p);}else state.profiles[newName]=p;
        selectedProfile=newName;Gauntlet.cloneFromMe(state);saveStateNow();renderProfiles();renderExperiment();setStatus(`Applied and saved profile: ${newName}`);
      }catch(err){alert(err instanceof Error?err.message:String(err));}
    };
  }

  function inputRow(container:HTMLElement,label:string,value:string,type="text",disabled=false):HTMLInputElement{
    const lab=el("label","field-label",label);const inp=el("input","input") as HTMLInputElement;inp.type=type;inp.value=value;inp.disabled=disabled;container.append(lab,inp);return inp;
  }

  function renderExperiment(): void {
    const panel=qs<HTMLElement>("#experiment-panel");panel.innerHTML="";
    const layout=el("div","experiment-layout");panel.appendChild(layout);
    const party=el("section","card party-card");layout.appendChild(party);party.appendChild(el("div","card-title","Party"));
    party.appendChild(el("p","muted party-helper","Slot 1 is used for Fortify XP calculations. Identical stand-ins are automatically deduplicated during optimization."));
    const table=el("table","party-table");party.appendChild(table);const head=el("tr");["Slot","Profile","Current role"].forEach(h=>head.appendChild(el("th","",h)));table.appendChild(head);
    const names=profileNames();
    for(let i=0;i<5;i++){
      const slot=state.party[i];const tr=el("tr");tr.appendChild(el("td","slot-label",`Slot ${i+1}`));
      const ptd=el("td");const ps=el("select","input") as HTMLSelectElement;for(const name of names){const o=el("option") as HTMLOptionElement;o.value=name;o.textContent=name;o.selected=name===slot.profile_name;ps.appendChild(o);}ptd.appendChild(ps);tr.appendChild(ptd);
      const rtd=el("td");const rs=roleSelect(slot.manual_role);rtd.appendChild(rs);tr.appendChild(rtd);table.appendChild(tr);
      ps.onchange=()=>{slot.profile_name=ps.value;saveStateNow();};rs.onchange=()=>{slot.manual_role=rs.value as Gauntlet.Role;saveStateNow();};
    }
    const runActions=el("div","actions party-run-actions");party.appendChild(runActions);
    const sim=el("button","primary","Simulate current roles");const opt=el("button","primary","Optimize all role assignments");const cancel=el("button","secondary","Cancel");cancel.disabled=!running;runActions.append(sim,opt,cancel);
    sim.disabled=!!running;opt.disabled=!!running;
    sim.onclick=()=>simulateCurrent();opt.onclick=()=>optimizeCurrent();cancel.onclick=()=>cancelRun();

    const optimizer=el("section","card");layout.appendChild(optimizer);optimizer.appendChild(el("div","card-title","Optimizer"));
    const form=el("div","form-grid optimizer-form");optimizer.appendChild(form);
    const objLabel=el("label","field-label","Objective");const obj=el("select","input") as HTMLSelectElement;for(const v of ["XP / hour","XP / run","Mean wave cleared","Chance to clear target"] as Gauntlet.Objective[]){const o=el("option") as HTMLOptionElement;o.value=v;o.textContent=v;o.selected=v===state.optimizer.objective;obj.appendChild(o);}form.append(objLabel,obj);
    const target=state.optimizer.objective==="Chance to clear target"?inputRow(form,"Target wave",String(state.optimizer.target_wave),"number"):null;
    const pre=inputRow(form,"Pre-screen runs / candidate",String(state.optimizer.pre_screen_runs),"number");
    const cutoff=inputRow(form,"Pre-screen cutoff (% of best)",editableNumber(state.optimizer.pre_screen_filter*100,6),"number");
    const screen=inputRow(form,"Screening runs / survivor",String(state.optimizer.screening_runs),"number");
    const final=inputRow(form,"Final runs / finalist",String(state.optimizer.finalist_runs),"number");
    const finalists=inputRow(form,"Finalists",String(state.optimizer.finalist_count),"number");
    const seed=inputRow(form,"Random seed",String(state.optimizer.seed),"number");
    const checks=el("div","checks");optimizer.appendChild(checks);
    const health=checkbox("Require at least one Health player",state.optimizer.require_health);const force=checkbox("Require at least one Force player",state.optimizer.require_force);checks.append(health.wrap,force.wrap);
    const persist=()=>{state.optimizer.objective=obj.value as Gauntlet.Objective;if(target)state.optimizer.target_wave=Math.max(1,intValue(target,30));state.optimizer.pre_screen_runs=Math.max(1,intValue(pre,10));state.optimizer.pre_screen_filter=percentValue(cutoff,0.9);state.optimizer.screening_runs=Math.max(1,intValue(screen,100));state.optimizer.finalist_runs=Math.max(1,intValue(final,3000));state.optimizer.finalist_count=Math.max(1,intValue(finalists,8));state.optimizer.seed=intValue(seed,12345);state.optimizer.require_health=health.input.checked;state.optimizer.require_force=force.input.checked;saveStateDebounced();};
    obj.addEventListener("change",()=>{persist();renderExperiment();});
    [target,pre,cutoff,screen,final,finalists,seed,health.input,force.input].filter((x):x is HTMLInputElement=>x!==null).forEach(x=>{x.addEventListener("change",persist);x.addEventListener("input",persist);});
    const presets=el("div","preset-row");optimizer.appendChild(presets);presets.appendChild(el("span","","Run size:"));for(const name of ["Fast","Standard","Precise"]){const b=el("button","secondary small",name);b.onclick=()=>{const p=state.settings.run_presets[name];if(!p)return;state.optimizer.pre_screen_runs=p.pre_screen_runs;state.optimizer.screening_runs=p.screening_runs;state.optimizer.finalist_runs=p.finalist_runs;state.optimizer.finalist_count=p.finalist_count;saveStateNow();renderExperiment();};presets.appendChild(b);}
    optimizer.appendChild(el("p","muted","Pre-screening uses a handful of runs to cull clearly weak assignments by the relative cutoff. Survivors get the normal screen, then only the top finalists receive the large sample."));
  }

  function checkbox(label:string,checked:boolean):{wrap:HTMLElement,input:HTMLInputElement}{const wrap=el("label","check");const input=el("input") as HTMLInputElement;input.type="checkbox";input.checked=checked;wrap.append(input,document.createTextNode(label));return{wrap,input};}

  function showGameModel(): void {
    gameTabVisible=true;addTabButton("game","Game model",true,closeGameModel);renderGameModel();selectTab("game");setStatus("Opened Game model");
  }
  function closeGameModel():void{gameTabVisible=false;document.querySelector('.tab-item[data-tab="game"]')?.remove();qs<HTMLElement>("#game-panel").hidden=true;selectTab("experiment");setStatus("Closed Game model");}

  function showHelp():void{
    if (activeTab !== "help") helpReturnTab = activeTab || "profiles";
    helpTabVisible=true;
    const btn=addTabButton("help","Help",true,closeHelp);
    const bar=qs<HTMLElement>("#tabs");
    const helpItem=btn.closest<HTMLElement>(".tab-item")!;
    const gameItem=bar.querySelector<HTMLElement>('.tab-item[data-tab="game"]');
    const firstResult=bar.querySelector<HTMLElement>('.tab-item[data-tab^="results-"]');
    const before=gameItem||firstResult;
    if(before&&before!==helpItem)bar.insertBefore(helpItem,before);
    renderHelp();
    selectTab("help");
    setStatus("Opened help");
  }

  function closeHelp():void{
    helpTabVisible=false;
    localStorage.setItem(HELP_DISMISSED_KEY,"1");
    document.querySelector('.tab-item[data-tab="help"]')?.remove();
    document.querySelector('.tab-panel[data-tab="help"]')?.remove();
    const returnTab=document.querySelector(`.tab-button[data-tab="${helpReturnTab}"]`) ? helpReturnTab : "profiles";
    selectTab(returnTab);
    setStatus("Closed help");
  }

  function renderHelp():void{
    let panel=document.querySelector<HTMLElement>('.tab-panel[data-tab="help"]');
    if(!panel){panel=el("main","tab-panel help-panel");panel.dataset.tab="help";qs("#panels").appendChild(panel);}
    panel.innerHTML=`
      <article class="help-content">
        <header class="help-hero">
          <h1>Gauntlet Lab</h1>
          <p>Gauntlet Lab is a browser-based simulator and strategy optimizer for the <strong>Gauntlet</strong> minigame in ScapeWatch. It helps compare fixed-role raid compositions, estimate wave progression, and optimize Fortify XP.</p>
        </header>

        <nav class="help-toc" aria-label="Help topics">
          <a href="#help-quick-start">Quick start</a>
          <a href="#help-profiles">Profiles</a>
          <a href="#help-experiment">Experiment</a>
          <a href="#help-results">Results</a>
          <a href="#help-simulation">Simulation model</a>
          <a href="#help-xp">Fortify XP</a>
          <a href="#help-game-model">Game Model</a>
          <a href="#help-privacy">Privacy & accuracy</a>
        </nav>

        <section id="help-quick-start">
          <h2>Quick start</h2>
          <ol>
            <li>Edit <strong>Me</strong> in Profiles to match your character.</li>
            <li>Choose the five raid participants in Experiment. Slot 1 is the character whose Fortify XP is tracked.</li>
            <li>Pick an objective such as mean wave, target-wave probability, XP/run, or XP/hour.</li>
            <li>Either simulate the current roles or optimize all fixed-role assignments.</li>
            <li>Compare completed runs in separate Results tabs.</li>
          </ol>
        </section>

        <section id="help-profiles">
          <h2>Profiles</h2>
          <p>A profile describes one player or stand-in. Each profile can have its own movement speed, backpack size, role tiers, gather/process times, success chances, per-role double-gather chance, and per-role material-save chance, and a shared Autoprocess / autobank unlock (0%, 5%, or 15%). Gather/process times are entered at normal out-of-fortress speed; the simulator applies the Game Model's Fortress speed-up internally.</p>
          <p>Generic T0 through T11 profiles are included as convenient starting points. The built-in <strong>Clone</strong> automatically follows <strong>Me</strong>, except its movement speed is 90% of Me's speed. Other profiles can be dragged to reorder them; that order is saved in the browser.</p>
        </section>

        <section id="help-experiment">
          <h2>Experiment</h2>
          <p>The Experiment tab defines the five participants in the raid and the optimization target. Slot 1 is special only for XP calculations: put the profile whose Fortify XP you care about there. Target wave is shown only when optimizing for chance to clear a target.</p>
          <p>The optimizer uses three stages. A tiny pre-screen removes clearly weak assignments, screening gives the survivors more runs, and the finalists receive the largest sample. Fast, Standard, and Precise presets control the amount of work.</p>
        </section>

        <section id="help-results">
          <h2>Results</h2>
          <p>Each completed simulation or optimization opens in its own Results tab so you can change inputs and compare experiments side by side.</p>
          <p>Results include mean and median highest wave cleared, target-wave probability, Fortify XP per run and per hour, average duration, overrun rate, role assignments, and the wave-clear distribution.</p>
          <p><strong>Use selected roles in Experiment tab</strong> copies a ranked composition back into the current experiment for follow-up testing.</p>
        </section>

        <section id="help-simulation">
          <h2>How the simulation works</h2>
          <h3>Resource loops</h3>
          <p>Players walk from the fortress to a gathering node, gather until the backpack is full, walk to processing, attempt to process each raw resource once, then return to the fortress and deposit the processed resources into their assigned army stat.</p>
          <p>Gather failures consume time but produce nothing. Each successful material (including the bonus item from a double gather) awards full gathering XP and rolls its own lucky upgrade, autoprocess, and autobank outcomes. Lucky upgrades improve an item's material tier by one, except for Defense and T10+. A successful autoprocess immediately processes the item and awards half normal processing XP; its raw input may also be preserved by Material save %. Autobanked materials contribute immediately during gathering without occupying bag space. Raw autobanks divide the material's value by the raw-material divisor and round probabilistically. Items not autobanked fill the backpack; already-processed items skip processing actions at the processing node. Failed ordinary processing loses the raw item. Material-saved raw contributions remain outside backpack capacity, are totaled across the loop, and are floored once upon the normal fortress deposit.</p>

          <h3>Waves and combat</h3>
          <p>The raid has a two-minute preparation period before Wave 1. After that, waves arrive on a fixed global 20-second clock. Combat occurs every 1.5 seconds, with the first hit 1.5 seconds after a wave arrives. Killing a wave does not reset the global wave clock.</p>
          <p>Enemy damage resolves first. If the army dies to that hit, the player army does not attack on that combat round.</p>

          <h3>Wave stacking</h3>
          <p>If a new wave arrives while the current wave is still alive, the waves merge. Remaining HP and Force are added together, while Defense becomes the newly arriving wave's Defense. The entire merged stack must be killed. If another wave arrives before that happens, the raid is overrun.</p>
          <p>Incoming stacked waves do not count as cleared waves; only fully defeated waves count toward the final result.</p>

          <h3>Enemy Force and damage</h3>
          <p>Enemy total Force can be split between Melee, Ranged, and Magic with bounded random variation. For each incoming lane, effective player defense is the matching Force stat plus the army's Defense multiplied by the player defense factor.</p>
          <p>Both directions use the same mitigation constant. Incoming damage is calculated lane-by-lane, summed, then rounded to the nearest integer. Outgoing player damage uses combined player Force against raw enemy Defense, then floors the result. Both constants are editable in Game Model.</p>
        </section>

        <section id="help-xp">
          <h2>Fortify XP</h2>
          <p>Each gather or process action earns Fortify XP based on the wave active when the action happens. Successful actions earn full action XP; failed actions earn a reduced amount. The raid also awards a completion bonus based on the highest wave actually cleared.</p>
          <p>Because XP per action increases with wave depth, the best XP/hour setup can differ from the composition that reaches the highest average wave.</p>
        </section>

        <section id="help-game-model">
          <h2>Game Model</h2>
          <p>Most players should not need to change the underlying model. Use <strong>File → Show Game Model</strong> if you want to run sensitivity tests or adjust mechanics as new information becomes available.</p>
          <p>The model includes node distances, wave/combat timing, starting stats, a shared mitigation constant, player defense factor, enemy scaling, lane variation, XP formulas, material values, lucky upgrade chance, and other simulation assumptions. Enemy HP growth is 1.039 per wave with a 1.55× jump every 20 waves through Wave 100; after Wave 100, it eases to 1.022 per wave with 1.06× milestone jumps. The easing wave and both late-game factors are adjustable. Game Model defaults can be restored without resetting your profiles.</p>
        </section>

        <section id="help-privacy">
          <h2>Saving, privacy, and accuracy</h2>
          <p>Profiles, experiment settings, Game Model changes, and UI preferences are stored locally in your browser. Gauntlet Lab does not require a ScapeWatch login or upload your character profiles or simulation results.</p>
          <p>Gauntlet Lab is an unofficial community simulator. Some mechanics are documented directly and others are inferred or calibrated from observed gameplay. It is generally most useful for comparing strategies rather than treating any single probability as an exact prediction.</p>
          <p>If real gameplay repeatedly disagrees with the simulator, concrete observations such as player stats, enemy Force/Defense, damage taken or dealt, wave timing, and stacking behavior are especially useful for refining the model.</p>
        </section>

        <footer class="help-footer">
          <p>Gauntlet Lab is an unofficial community project and is not affiliated with or endorsed by ScapeWatch.</p>
          <button id="close-help" class="secondary">Close Help</button>
        </footer>
      </article>`;
    qs<HTMLButtonElement>("#close-help").onclick=closeHelp;
  }

  function renderGameModel(): void {
    const panel=qs<HTMLElement>("#game-panel");panel.innerHTML="";panel.dataset.tab="game";
    const header=el("div","model-header");header.appendChild(el("h2","","Game model"));panel.appendChild(header);
    panel.appendChild(el("p","muted","These are model assumptions, not hidden constants. Change them freely for sensitivity tests."));
    const form=el("div","form-grid game-form");panel.appendChild(form);
    const fields:[keyof Gauntlet.GameConfig,string][]=[
      ["fortress_node_distance","Fortress ↔ node distance (px)"],["gather_process_distance","Gather ↔ process distance (px)"],["action_time_min","Minimum action time (s)"],["action_time_max","Maximum action time (s)"],["fortress_speedup","Fortress speed-up"],["prep_seconds","Prep time before wave 1 (s)"],["wave_interval","Wave interval (s)"],["combat_interval","Combat interval (s)"],["starting_stat","Starting army stat"],["mitigation_constant","Mitigation constant"],["player_defense_factor","Player defense factor"],["lane_noise_per_wave","Lane-noise bound growth / wave"],["lane_noise_cap","Lane-noise maximum bound"],["health_base","Enemy health base coefficient"],["health_growth","Enemy HP growth through easing wave"],["health_milestone_mult","Enemy HP × per milestone through easing wave"],["health_milestone_every","Health milestone every N waves"],["health_easing_wave","Enemy HP easing after wave"],["health_late_growth","Enemy HP growth after easing"],["health_late_milestone_mult","Enemy HP × per milestone after easing"],["attack_growth","Enemy attack growth"],["defense_per_wave","Enemy defense / wave"],["action_xp_base","Action XP base"],["action_xp_wave_slope","Action XP / wave"],["failure_xp_mult","Failure XP multiplier"],["completion_xp_power","Completion XP exponent"],["raw_material_value_divisor","Raw material value divisor"],["lucky_upgrade_chance","Lucky upgrade chance (%)"],["max_wave","Simulation wave ceiling"]
    ];
    const inputs=new Map<keyof Gauntlet.GameConfig,HTMLInputElement>();
    for(const [key,label] of fields){
      const value=key==="lucky_upgrade_chance"?editableNumber(state.game.lucky_upgrade_chance*100):String(state.game[key] as any);
      const inp=inputRow(form,label,value,"number");
      if(key==="lucky_upgrade_chance"){inp.min="0";inp.max="100";inp.step="0.01";}
      inputs.set(key,inp);
    }
    const noise=checkbox("Randomize enemy Force allocation across lanes",state.game.use_lane_noise);panel.appendChild(noise.wrap);
    const matsWrap=el("div","form-grid single-form");panel.appendChild(matsWrap);const mats=inputRow(matsWrap,"Processed material values by tier (T0 onward)",state.game.material_values.join(","));panel.appendChild(el("p","muted",`Comma-separated. The number of entries sets the maximum profile tier; ${state.game.material_values.length} entries currently allow T0–T${maxProfileTier()}.`));
    const actions=el("div","actions");panel.appendChild(actions);const restore=el("button","secondary","Restore game-model defaults");const apply=el("button","primary","Apply game-model changes");const close=el("button","secondary","Close Game Model");close.onclick=closeGameModel;actions.append(restore,apply,close);
    restore.onclick=()=>{if(!confirm("Restore only Game model settings from factory defaults? Profiles and Experiment settings will be left unchanged."))return;state.game=Gauntlet.deepClone(factoryState.game);saveStateNow();renderGameModel();setStatus("Restored game-model defaults");};
    apply.onclick=()=>{try{for(const [key] of fields){const inp=inputs.get(key)!;(state.game as any)[key]=key==="lucky_upgrade_chance"?roundDecimal(numValue(inp)/100):(key==="health_milestone_every"||key==="health_easing_wave"||key==="max_wave")?intValue(inp):numValue(inp);}if(!(state.game.action_time_min>0)||state.game.action_time_max<state.game.action_time_min)throw new Error("Action time limits must be positive, with maximum at least as large as minimum.");if(!(state.game.fortress_speedup>0))throw new Error("Fortress speed-up must be greater than zero.");if(!(state.game.mitigation_constant>0)||!Number.isFinite(state.game.mitigation_constant))throw new Error("Mitigation constant must be a positive finite number.");if(!(state.game.player_defense_factor>=0)||!Number.isFinite(state.game.player_defense_factor))throw new Error("Player defense factor must be a nonnegative finite number.");if(!Number.isInteger(state.game.health_easing_wave)||state.game.health_easing_wave<1)throw new Error("Enemy HP easing wave must be a positive integer.");if(!Number.isInteger(state.game.health_milestone_every)||state.game.health_milestone_every<1)throw new Error("Health milestone interval must be a positive integer.");if(!(state.game.health_late_growth>0)||!Number.isFinite(state.game.health_late_growth)||!(state.game.health_late_milestone_mult>0)||!Number.isFinite(state.game.health_late_milestone_mult))throw new Error("Late-game enemy HP growth and milestone multiplier must be positive finite numbers.");if(!Number.isFinite(state.game.lucky_upgrade_chance)||state.game.lucky_upgrade_chance<0||state.game.lucky_upgrade_chance>1)throw new Error("Lucky upgrade chance must be between 0% and 100%.");state.game.use_lane_noise=noise.input.checked;const vals=mats.value.split(",").map(x=>Number(x.trim())).filter(Number.isFinite).map(Math.trunc);if(!vals.length)throw new Error("Material values cannot be empty");state.game.material_values=vals;clampProfilesToGameModel();saveStateNow();renderProfiles();renderExperiment();setStatus("Applied and saved game-model changes");}catch(err){alert(err instanceof Error?err.message:String(err));}};
  }

  function snapshotState():Gauntlet.AppState{return Gauntlet.deepClone(state);}
  function setRunning(on:boolean):void{renderExperiment();qs<HTMLButtonElement>("#global-cancel").disabled=!on;}

  async function simulateCurrent():Promise<void>{
    if(running)return;saveStateNow();const snap=snapshotState();const roles=snap.party.map(s=>s.manual_role);running=new BrowserSimulationRunner();setRunning(true);setStatus(`Simulating current party (${snap.optimizer.finalist_runs.toLocaleString()} runs)…`,0,snap.optimizer.finalist_runs);
    try{const result=await running.runStage(snap,[roles],snap.optimizer.finalist_runs,snap.optimizer.seed,"simulate",progressUpdate);createResultsTab(result,snap);setStatus("Finished. Saved 1 result in a new result tab.");}catch(err){handleRunError(err);}finally{running=null;setRunning(false);}
  }

  async function optimizeCurrent():Promise<void>{
    if(running)return;saveStateNow();const snap=snapshotState();running=new BrowserSimulationRunner();setRunning(true);
    try{
      const assignments=Gauntlet.enumerateUniqueAssignments(snap);setStatus(`Pre-screening ${assignments.length.toLocaleString()} assignments…`);
      const pre=await running.runStage(snap,assignments,snap.optimizer.pre_screen_runs,snap.optimizer.seed,"pre",progressUpdate);
      const survivors=Gauntlet.filterByRelativeObjective(pre,snap.optimizer.objective,snap.optimizer.pre_screen_filter);
      const screened=await running.runStage(snap,survivors.map(r=>r.roles),snap.optimizer.screening_runs,snap.optimizer.seed+1_000_000,"screen",progressUpdate);
      screened.sort((a,b)=>Gauntlet.objectiveValue(b.metrics,snap.optimizer.objective)-Gauntlet.objectiveValue(a.metrics,snap.optimizer.objective));
      const finalists=screened.slice(0,Math.max(1,Math.min(snap.optimizer.finalist_count,screened.length)));
      const final=await running.runStage(snap,finalists.map(r=>r.roles),snap.optimizer.finalist_runs,snap.optimizer.seed+10_000_000,"final",progressUpdate);
      final.sort((a,b)=>Gauntlet.objectiveValue(b.metrics,snap.optimizer.objective)-Gauntlet.objectiveValue(a.metrics,snap.optimizer.objective));
      createResultsTab(final,snap);setStatus(`Finished. Saved ${final.length} result(s) in a new result tab.`);
    }catch(err){handleRunError(err);}finally{running=null;setRunning(false);}
  }

  function cancelRun():void{if(running){running.cancel();setStatus("Stopping after the current simulation batches…");}}
  function handleRunError(err:unknown):void{if(err instanceof CancelledError)setStatus("Simulation cancelled");else{console.error(err);setStatus("Simulation failed");alert(err instanceof Error?err.message:String(err));}}
  function progressUpdate(stage:string,runsDone:number,totalRuns:number,candidatesDone:number,totalCandidates:number):void{
    const labels:Record<string,string>={pre:"Pre-screening",screen:"Screening",final:"Finalizing",simulate:"Simulating"};const label=labels[stage]||stage;
    if(stage==="simulate")setStatus(`${label}: ${runsDone.toLocaleString()} / ${totalRuns.toLocaleString()} runs completed…`,runsDone,totalRuns);
    else{const noun=stage==="final"?"finalists":"candidates";setStatus(`${label}: ${runsDone.toLocaleString()} / ${totalRuns.toLocaleString()} runs completed (${candidatesDone.toLocaleString()} / ${totalCandidates.toLocaleString()} ${noun} complete)…`,runsDone,totalRuns);}
  }

  class CancelledError extends Error {}
  interface StageTask{taskId:number;candidateIndex:number;roles:Gauntlet.Role[];startIndex:number;count:number;baseSeed:number;}
  class BrowserSimulationRunner{
    private workers:Worker[]=[];private cancelled=false;private rejectActive:((e:any)=>void)|null=null;
    cancel():void{this.cancelled=true;for(const w of this.workers)w.terminate();this.workers=[];if(this.rejectActive)this.rejectActive(new CancelledError("cancelled"));}
    runStage(state:Gauntlet.AppState,assignments:Gauntlet.Role[][],runs:number,seed:number,stage:string,progress:(stage:string,runsDone:number,totalRuns:number,candidatesDone:number,totalCandidates:number)=>void):Promise<Gauntlet.CandidateResult[]>{
      if(!assignments.length)return Promise.resolve([]);const runCount=Math.max(1,Math.trunc(runs));const batch=Math.max(1,Math.trunc(state.settings.simulation_batch_size||100));const profiles=state.party.map(s=>state.profiles[s.profile_name]);const realIndex=Math.max(0,state.party.findIndex(s=>s.is_real_player));
      const tasks:StageTask[]=[];let taskId=0;assignments.forEach((roles,ci)=>{for(let start=0;start<runCount;start+=batch)tasks.push({taskId:taskId++,candidateIndex:ci,roles,startIndex:start,count:Math.min(batch,runCount-start),baseSeed:seed});});
      const totalRuns=assignments.length*runCount,totalCandidates=assignments.length;const aggs=assignments.map(()=>Gauntlet.emptyAggregate());const finished=new Array(assignments.length).fill(false);let runsDone=0,candidatesDone=0,nextTask=0,doneTasks=0;
      const workerCount=Math.max(1,Math.min((navigator.hardwareConcurrency||4),tasks.length));
      return new Promise((resolve,reject)=>{
        this.rejectActive=reject;const cleanup=()=>{for(const w of this.workers)w.terminate();this.workers=[];this.rejectActive=null;};
        const dispatch=(w:Worker)=>{if(this.cancelled)return;if(nextTask>=tasks.length)return;w.postMessage({kind:"run",...tasks[nextTask++]});};
        for(let i=0;i<workerCount;i++){
          const w=new Worker("worker.js");this.workers.push(w);
          w.onmessage=(ev:MessageEvent<any>)=>{const msg=ev.data;if(msg.kind==="ready"){dispatch(w);return;}if(msg.kind==="error"){cleanup();reject(new Error(msg.message));return;}if(msg.kind==="done"){
            Gauntlet.mergeAggregate(aggs[msg.candidateIndex],msg.aggregate as Gauntlet.Aggregate);runsDone+=msg.count;doneTasks++;
            if(!finished[msg.candidateIndex]&&aggs[msg.candidateIndex].runs>=runCount){finished[msg.candidateIndex]=true;candidatesDone++;}
            progress(stage,Math.min(runsDone,totalRuns),totalRuns,candidatesDone,totalCandidates);
            if(doneTasks>=tasks.length){const out=assignments.map((roles,idx)=>({roles:[...roles],metrics:Gauntlet.aggregateToMetrics(aggs[idx],state.optimizer.target_wave)}));cleanup();resolve(out);return;}dispatch(w);
          }};
          w.onerror=e=>{cleanup();reject(new Error(e.message||"Worker failed"));};w.postMessage({kind:"init",profiles,cfg:state.game,realIndex});
        }
      });
    }
  }

  function createResultsTab(results:Gauntlet.CandidateResult[],snapshot:Gauntlet.AppState):void{
    const id=`results-${++resultsCounter}`;const data:ResultTabData={id,label:`Results ${resultsCounter}`,results,snapshot,selected:0};resultTabs.set(id,data);addTabButton(id,data.label,false,()=>closeResultTab(id));renderResultTab(data);selectTab(id);
  }
  function renderResultTab(data:ResultTabData):void{
    let panel=document.querySelector<HTMLElement>(`.tab-panel[data-tab="${data.id}"]`);if(!panel){panel=el("main","tab-panel result-panel");panel.dataset.tab=data.id;qs("#panels").appendChild(panel);}panel.innerHTML="";
    const split=el("div","result-split");panel.appendChild(split);applyAllSplitRatios();
    const top=el("section","card result-top");
    const handle=el("div","splitter");
    const bottomShell=el("div","result-bottom-shell");
    const bottom=el("section","card result-bottom");
    split.append(top,handle,bottomShell);bottomShell.appendChild(bottom);
    top.appendChild(el("div","card-title","Rankings"));
    bottom.appendChild(el("div","card-title","Selected result"));

    const showTarget=data.snapshot.optimizer.objective==="Chance to clear target";
    const tableWrap=el("div","table-scroll");top.appendChild(tableWrap);const table=el("table","results-table");tableWrap.appendChild(table);const hr=el("tr");const headers=["#","Roles by slot","Mean cleared","Median",...(showTarget?["P(target+)"]:[]),"XP/run","XP/hour","Run duration","Overrun"];for(const h of headers)hr.appendChild(el("th","",h));table.appendChild(hr);
    const rows:HTMLTableRowElement[]=[];
    const detail=el("pre","result-detail");bottom.appendChild(detail);
    data.results.forEach((res,idx)=>{
      const m=res.metrics;const tr=el("tr",idx===data.selected?"selected":"") as HTMLTableRowElement;
      const vals=[String(idx+1),res.roles.map((r,i)=>`${i+1}: ${r}`).join(" | "),fmt(m.mean_cleared,3),String(m.median_cleared),...(showTarget?[pct(m.target_probability)]:[]),fmt(m.mean_xp_run,0),fmt(m.mean_xp_hour,0),formatDuration(m.mean_duration),pct(m.overrun_rate)];
      vals.forEach((v,i)=>tr.appendChild(el("td",i===1?"assignment":"",v)));
      tr.onclick=()=>{data.selected=idx;rows.forEach((row,j)=>row.classList.toggle("selected",j===idx));updateResultDetail(detail,data.results[idx],data.snapshot);};
      rows.push(tr);table.appendChild(tr);
    });

    const actions=el("div","actions result-actions");bottomShell.appendChild(actions);
    const use=el("button","primary","Use selected roles in Experiment tab");
    const close=el("button","secondary","Close result tab");
    actions.append(close,use);
    use.onclick=()=>{const res=data.results[data.selected];res.roles.forEach((r,i)=>state.party[i].manual_role=r);saveStateNow();renderExperiment();selectTab("experiment");setStatus("Copied selected role assignment to the Experiment tab");};
    close.onclick=()=>closeResultTab(data.id);
    updateResultDetail(detail,data.results[data.selected],data.snapshot);

    let dragging=false,startY=0,startRatio=state.settings.results_top_ratio;
    handle.onpointerdown=e=>{dragging=true;startY=e.clientY;startRatio=state.settings.results_top_ratio;handle.setPointerCapture(e.pointerId);};
    handle.onpointermove=e=>{if(!dragging)return;const rect=split.getBoundingClientRect();const ratio=Gauntlet.clamp(startRatio+(e.clientY-startY)/Math.max(1,rect.height),0.20,0.75);state.settings.results_top_ratio=ratio;applyAllSplitRatios();};
    handle.onpointerup=e=>{if(!dragging)return;dragging=false;try{handle.releasePointerCapture(e.pointerId);}catch{}saveStateNow();};
  }
  function updateResultDetail(pre:HTMLElement,res:Gauntlet.CandidateResult,snap:Gauntlet.AppState):void{
    const m=res.metrics;const lines:string[]=["ROLE ASSIGNMENT","---------------"];res.roles.forEach((role,i)=>lines.push(`Slot ${String(i+1).padEnd(3)} ${snap.party[i].profile_name.padEnd(18)}  ${role}`));
    const metric=(label:string,val:string)=>`${(label+":").padEnd(22)}${val}`;const summary=[metric("Runs",m.runs.toLocaleString()),metric("Mean cleared",m.mean_cleared.toFixed(4)),metric("Median cleared",String(m.median_cleared)),metric("Central 80%",`${m.p10_cleared} – ${m.p90_cleared}`)];if(snap.optimizer.objective==="Chance to clear target")summary.push(metric(`P(clear ${snap.optimizer.target_wave}+)`,pct(m.target_probability)));summary.push(metric("Mean XP / run",fmt(m.mean_xp_run,1)),metric("Mean XP / hour",fmt(m.mean_xp_hour,1)),metric("Mean run duration",formatDuration(m.mean_duration)),metric("HP-death rate",pct(m.hp_death_rate)),metric("Overrun rate",pct(m.overrun_rate)));lines.push("","SUMMARY","-------",...summary,"","WAVE DISTRIBUTION","-----------------");
    const waves=Object.keys(m.distribution).map(Number).sort((a,b)=>a-b);for(const w of waves){const count=m.distribution[w],bar="█".repeat(Math.min(50,Math.round(50*count/m.runs)));lines.push(`${String(w).padStart(3)}: ${(100*count/m.runs).toFixed(2).padStart(6)}%  ${bar}`);}
    lines.push("","FORTRESS STATS","--------------",metric("HP (current / max)",`${fmt(m.mean_final_current_hp,1)} / ${fmt(m.mean_final_max_hp,1)}`),metric("Melee force",fmt(m.mean_final_melee,1)),metric("Ranged force",fmt(m.mean_final_ranged,1)),metric("Magic force",fmt(m.mean_final_magic,1)),metric("Defense",fmt(m.mean_final_defense,1)));
    pre.textContent=lines.join("\n");
  }
  function closeResultTab(id:string):void{
    const tabs=Array.from(document.querySelectorAll<HTMLElement>(".tab-item"));
    const closingIndex=tabs.findIndex(tab=>tab.dataset.tab===id);
    const nextTab=closingIndex>=0 ? (tabs[closingIndex+1]?.dataset.tab ?? tabs[closingIndex-1]?.dataset.tab ?? "experiment") : "experiment";
    resultTabs.delete(id);
    document.querySelector(`.tab-item[data-tab="${id}"]`)?.remove();
    document.querySelector(`.tab-panel[data-tab="${id}"]`)?.remove();
    if(activeTab===id)selectTab(nextTab);
  }
  function applyAllSplitRatios():void{document.documentElement.style.setProperty("--result-top",`${state.settings.results_top_ratio*100}%`);}

  async function init():Promise<void>{
    try{
      await loadConfig();
      buildMenus();
      renderTabsBase();
      renderProfiles();
      renderExperiment();
      qs<HTMLButtonElement>("#global-cancel").onclick=cancelRun;
      if(localStorage.getItem(HELP_DISMISSED_KEY)==="1") selectTab("profiles");
      else showHelp();
      setStatus("Ready");
    }
    catch(err){
      console.error(err);
      const bootError=qs<HTMLElement>("#boot-error");
      bootError.hidden=false;
      const detail=err instanceof Error?err.message:String(err);
      const fileHint=window.location.protocol==="file:" ? " The web build must be served over HTTP(S), not opened directly as a file." : "";
      bootError.textContent=`Gauntlet Lab could not start: ${detail}.${fileHint}`;
    }
  }
  window.addEventListener("DOMContentLoaded",init);
}
