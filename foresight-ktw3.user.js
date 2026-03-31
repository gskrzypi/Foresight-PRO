// ==UserScript==
// @name        Foresight KTW3
// @namespace   foresight-ktw3
// @version     15.0
// @description Foresight PRO - Recirc dashboard + Chute Analysis for KTW3
// @author      gskrzypi
// @match       https://sort-eu.aka.amazon.com/*
// @match       https://stem-eu.corp.amazon.com/*
// @connect     sort-eu.aka.amazon.com
// @connect     stem-eu.corp.amazon.com
// @grant       GM_xmlhttpRequest
// @grant       GM_addStyle
// @run-at      document-idle
// ==/UserScript==

(function() {
    'use strict';

    var GQL = 'https://' + window.location.hostname + '/graphql';
    var NID = 'KTW3';
    var QUERY = "query getFacilityProjections($nodeId: String!) { facilityProjections(nodeId: $nodeId) { id nodeId createdAt destinations { edges { vertex { type name packages { id count } destinations { edges { vertex { type name criticalPullTime packages { id count } destinations { edges { vertex { type name criticalPullTime stackingFilter isMirroredResource packages { id count } } } } } } } loosePackages { loosePackages60min { stackingFilter count } } } } } } }";

    var refreshMs = 60000;
    var refreshTimer = null;
    var lastParsed = null;
    var activeTab = 'recirc';
    var sortCol = 'recirc';
    var sortAsc = false;
    var filterRecirc = false;

    // Analysis tab state
    var analysisSortCol = 'cptMinutes';
    var analysisSortAsc = true;
    var filterProblems = false;
    var filterChuteType = null;
    var staleData = false;
    var currentTheme = 'dark';
    var THEMES = {
        dark:    {bg:'#0a1628',hd:'#0d1f3c',sm:'#0b1830',bar:'#0b1830',st:'#0a1225',si:'#122040',th:'#1a2d4a',td:'#152540',hover:'#152a45',btn:'#1a2d4a',btnBorder:'#2a4060',input:'#1a2d4a',text:'#e0e0e0',textDim:'#6688aa',textHead:'#8899bb'},
        light:   {bg:'#f0f2f5',hd:'#e0e4ea',sm:'#e8ecf0',bar:'#e8ecf0',st:'#e0e4ea',si:'#fff',th:'#e0e4ea',td:'#dde',hover:'#e8ecf0',btn:'#dde',btnBorder:'#ccd',input:'#fff',text:'#222',textDim:'#556',textHead:'#556'},
        midnight:{bg:'#0a0a1a',hd:'#10102a',sm:'#0c0c20',bar:'#0c0c20',st:'#08081a',si:'#14143a',th:'#1a1a4a',td:'#12123a',hover:'#1a1a50',btn:'#1a1a4a',btnBorder:'#2a2a6a',input:'#1a1a4a',text:'#c0c0e0',textDim:'#6666aa',textHead:'#8888cc'},
        forest:  {bg:'#0a1a10',hd:'#0d2a15',sm:'#0b200e',bar:'#0b200e',st:'#0a1a0c',si:'#12301a',th:'#1a3a20',td:'#153020',hover:'#1a4025',btn:'#1a3a20',btnBorder:'#2a5030',input:'#1a3a20',text:'#d0e0d0',textDim:'#66aa77',textHead:'#88bb99'},
        amber:   {bg:'#1a1408',hd:'#2a200d',sm:'#201a0b',bar:'#201a0b',st:'#1a140a',si:'#302010',th:'#3a2a15',td:'#2a2010',hover:'#3a3020',btn:'#3a2a15',btnBorder:'#5a4020',input:'#3a2a15',text:'#e0d8c0',textDim:'#aa8855',textHead:'#bb9966'},
        purple:  {bg:'#140a1a',hd:'#200d2a',sm:'#1a0b20',bar:'#1a0b20',st:'#140a1a',si:'#2a1040',th:'#3a1a50',td:'#2a1540',hover:'#3a2050',btn:'#3a1a50',btnBorder:'#5a2a70',input:'#3a1a50',text:'#e0d0e8',textDim:'#9966aa',textHead:'#aa88cc'}
    };

    // Recirc rate history for sparkline (last 15 readings)
    var recircHistory = [];

    // Recirc rate thresholds (configurable)
    var threshWarn = 10; // orange %
    var threshAlarm = 25; // red %

    // Chute analysis constants (editable, saved to localStorage)
    var CHUTE_RATES_DEFAULT = {'F-A':800,'F-B':800,'F-C':450,'BOX':250,'BG':100,'OB':0,'KO':0,'Inne':0};
    var CHUTE_RATES = (function(){ try { var s = localStorage.getItem('foresight_chute_rates'); return s ? JSON.parse(s) : CHUTE_RATES_DEFAULT; } catch(e) { return CHUTE_RATES_DEFAULT; } })();
    var CHUTE_COLORS = {'F-A':'#2196f3','F-B':'#009688','F-C':'#9c27b0','BG':'#795548','BOX':'#ff9800','OB':'#607d8b'};

    // Load saved settings from localStorage
    (function loadSettings() {
        try {
            var s = localStorage.getItem('foresight_settings');
            if (s) {
                var o = JSON.parse(s);
                if (o.threshWarn !== undefined) threshWarn = o.threshWarn;
                if (o.threshAlarm !== undefined) threshAlarm = o.threshAlarm;
                if (o.currentTheme !== undefined) currentTheme = o.currentTheme;
            }
        } catch(e) {}
    })();
    function saveSettings() {
        try {
            localStorage.setItem('foresight_settings', JSON.stringify({threshWarn: threshWarn, threshAlarm: threshAlarm, currentTheme: currentTheme}));
            localStorage.setItem('foresight_chute_rates', JSON.stringify(CHUTE_RATES));
        } catch(e) {}
    }

    function classifyChute(name) {
        if (name.indexOf('F-A') === 0) return 'F-A';
        if (name.indexOf('FST') === 0) return 'F-A';
        if (name.indexOf('F-B') === 0) return 'F-B';
        if (name.indexOf('F-C') === 0) return 'F-C';
        if (name.indexOf('BG_') === 0) return 'BG';
        if (name.indexOf('BOX') === 0) return 'BOX';
        if (name.indexOf('OB') === 0) return 'OB';
        if (name.indexOf('KO') === 0) return 'KO';
        return 'Inne';
    }

    function getChuteRate(chuteType) {
        return CHUTE_RATES[chuteType] || 0;
    }

    function analyzeChutes(parsed) {
        if (!parsed || !parsed.rows) return [];
        var result = [];
        for (var i = 0; i < parsed.rows.length; i++) {
            var row = parsed.rows[i];
            var chutes = row.chutes || [];
            var typeCounts = {};
            for (var j = 0; j < chutes.length; j++) {
                var t = classifyChute(chutes[j]);
                typeCounts[t] = (typeCounts[t] || 0) + 1;
            }
            var totalChutes = chutes.length;
            var estimatedThroughput = 0;
            for (var tp in typeCounts) {
                estimatedThroughput += typeCounts[tp] * getChuteRate(tp);
            }
            var isMirror = totalChutes > 1;
            var v60 = row.v60 || 0;
            var onlyFc = (typeCounts['F-C'] === 1) && (!typeCounts['F-A']) && (!typeCounts['F-B']);
            var mirrorCandidate = onlyFc && v60 > (estimatedThroughput * 0.8);
            var mirrorRemoveCandidate = isMirror && v60 < 50 && !typeCounts['BG'];
            var utilizationPct = estimatedThroughput > 0 ? (v60 / estimatedThroughput) * 100 : 0;
            var warningLevel = 'none';
            if (utilizationPct > 100) warningLevel = 'exceeded';
            else if (utilizationPct > 80) warningLevel = 'approaching';
            var hasRecirc = (row.recirc || 0) > 0 || (row.rec || 0) > 0;
            var recircCount = (row.recirc || 0) + (row.rec || 0);
            var timeToFill = estimatedThroughput > 0 ? Math.round(((estimatedThroughput - v60) / estimatedThroughput) * 60) : 999;
            if (timeToFill < 0) timeToFill = 0;
            // CPT countdown in minutes
            var cptMinutes = 999;
            if (row.cpt) {
                var cptDiff = new Date(row.cpt).getTime() - Date.now();
                cptMinutes = Math.round(cptDiff / 60000);
            }
            // Priority score: lower = more urgent (recirc + close CPT = worst)
            var priority = cptMinutes - (hasRecirc ? 100 : 0);
            result.push({
                sf: row.sf,
                chutes: chutes,
                typeCounts: typeCounts,
                totalChutes: totalChutes,
                estimatedThroughput: estimatedThroughput,
                isMirror: isMirror,
                mirrorCandidate: mirrorCandidate,
                mirrorRemoveCandidate: mirrorRemoveCandidate,
                v60: v60,
                utilizationPct: utilizationPct,
                v120: row.v120 || 0,
                hasRecirc: hasRecirc,
                recircCount: recircCount,
                timeToFill: timeToFill,
                warningLevel: warningLevel,
                cpt: row.cpt,
                cptMinutes: cptMinutes,
                priority: priority,
                recoScore: (mirrorCandidate ? 3 : 0) + (mirrorRemoveCandidate ? 2 : 0) + (warningLevel === 'exceeded' ? 4 : (warningLevel === 'approaching' ? 1 : 0))
            });
        }
        return result;
    }

    var MONITOR_URL = 'https://monitorportal.amazon.com/igraph?SchemaName1=Service&DataSet1=Prod&Marketplace1=KTW3-ShippingSorter1Controller&HostGroup1=ALL&Host1=ALL&ServiceName1=WarehouseControlService&MethodName1=SortationOrchestrator.scan&Client1=ALL&MetricClass1=NONE&Instance1=NONE&Metric1=S01aa-scan&Period1=FiveMinute&Stat1=n&Label1=SortationOrchestrator.scan%20S01aa-scan&SchemaName2=Service&Metric2=S01ab-scan&Label2=SortationOrchestrator.scan%20S01ab-scan&SchemaName3=Service&Metric3=S01ac-scan&Label3=SortationOrchestrator.scan%20S01ac-scan&SchemaName4=Service&Metric4=S01ad-scan&Label4=SortationOrchestrator.scan%20S01ad-scan&SchemaName5=Service&MethodName5=SortationOrchestrator.divert&Metric5=RECIRC&Label5=SortationOrchestrator.divert%20RECIRC&SchemaName6=Service&Metric6=S01994&Label6=SortationOrchestrator.divert%20S01994&HeightInPixels=400&WidthInPixels=600&GraphTitle=Ship%20Sorter%20%7C%20Recirculation%20&DecoratePoints=true&Palette=nored&GraphType=zoomer&TZ=Europe%2FWarsaw@TZ%3A%20Warsaw&ShowLegendErrors=false&StartTime1=-P2D&EndTime1=-PT0H&FunctionExpression1=%28M1%2BM2%2BM3%2BM4%29-%28M5%2BM6%29&FunctionLabel1=Total%20success&FunctionYAxisPreference1=left&FunctionExpression2=M5&FunctionLabel2=Recirculation&FunctionYAxisPreference2=left&FunctionExpression3=M6&FunctionLabel3=Recirculation%20BYPASS&FunctionYAxisPreference3=left';
    var notifSent = false;

    // Request notification permission
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        Notification.requestPermission();
    }

    // Don't auto-replace body. Show widget first, dashboard on click.
    var widget = document.createElement('div');
    widget.style.cssText = 'position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:99999;background:#0d1f3c;border:1px solid #2a4060;border-top:none;border-radius:0 0 8px 8px;padding:4px 16px;cursor:pointer;font-family:Segoe UI,Arial,sans-serif;font-size:12px;color:#4a9eff;display:flex;align-items:center;gap:6px;box-shadow:0 2px 8px rgba(0,0,0,0.4)';
    widget.innerHTML = '&#9660; Foresight PRO Dashboard';
    document.body.appendChild(widget);

    var dashActive = false;
    widget.onclick = function() {
        if (dashActive) return;
        dashActive = true;
        widget.style.display = 'none';
        launchDashboard();
    };

    function launchDashboard() {
    // Replace body to kill React
    var oldBody = document.body;
    var newBody = document.createElement('body');
    newBody.style.cssText = 'margin:0;padding:0;background:#0a1628;font-family:Segoe UI,Arial,sans-serif;color:#e0e0e0;height:100vh;display:flex;flex-direction:column;overflow:hidden';
    oldBody.parentNode.replaceChild(newBody, oldBody);

    // Apply theme function
    function applyTheme(name) {
        var t = THEMES[name] || THEMES.dark;
        currentTheme = name;
        var b = document.body;
        b.style.background = t.bg;
        b.style.color = t.text;
        var css = '.hd{background:'+t.hd+'} .sm{background:'+t.sm+'} .bar{background:'+t.bar+'} .st{background:'+t.st+';color:'+t.textDim+'} .si{background:'+t.si+'} .si .l{color:'+t.textDim+'} th{background:'+t.th+';color:'+t.textHead+'} td{border-bottom-color:'+t.td+'} tr:hover{background:'+t.hover+'} .b{background:'+t.btn+';color:'+t.textDim+';border-color:'+t.btnBorder+'} .b:hover{background:'+t.hover+';color:'+t.text+'} .bar input{background:'+t.input+';color:'+t.text+';border-color:'+t.btnBorder+'} .tab{color:'+t.textHead+'} .tab.on{color:'+t.text+';background:'+t.bg+'} .tab:hover{background:'+t.sm+'} .inf{color:'+t.textDim+'} .ck{color:'+t.textDim+'} .cat{background:'+t.si+'} .cat:hover{background:'+t.th+'} .cl a{background:'+t.th+';color:'+t.textDim+'} .cl a:hover{background:'+t.hover+';color:'+t.text+'}';
        var themeStyle = document.getElementById('theme-css');
        if (!themeStyle) { themeStyle = document.createElement('style'); themeStyle.id = 'theme-css'; document.head.appendChild(themeStyle); }
        themeStyle.textContent = css;
    }

    // Styles
    var style = document.createElement('style');
    style.textContent = [
        '.hd{display:flex;align-items:center;justify-content:space-between;padding:8px 16px;background:#0d1f3c;flex-shrink:0}',
        '.hd h1{font-size:16px;color:#fff;margin:0} .hd small{font-size:11px;color:#6688aa;display:block;font-weight:normal}',
        '.hr{display:flex;align-items:center;gap:8px} .ck{font-size:12px;color:#6688aa}',
        '.b{background:#1a2d4a;color:#8899aa;border:1px solid #2a4060;border-radius:4px;padding:5px 12px;cursor:pointer;font-size:12px}',
        '.b:hover{background:#2a3d5a;color:#fff} .b.on{background:#2a5090;color:#fff;border-color:#4a9eff} .b.rd{background:#c0392b;color:#fff}',
        '.tabs{display:flex;flex-shrink:0}',
        '.tab{padding:8px 20px;font-size:13px;font-weight:600;cursor:pointer;color:#8899bb;background:transparent;border:none;border-bottom:3px solid transparent}',
        '.tab:hover{color:#ccd;background:#0d1a30} .tab.on{color:#fff;border-bottom-color:#4a9eff;background:#0d1a30}',
        '.sm{display:flex;gap:4px;padding:6px 16px;background:#0b1830;flex-shrink:0;flex-wrap:wrap}',
        '.si{background:#122040;padding:8px 14px;border-radius:4px;font-size:11px;border-left:3px solid #2a5080}',
        '.si .n{font-size:20px;font-weight:700;color:#fff} .si .l{color:#6688aa;font-size:9px;text-transform:uppercase}',
        '.si.re{border-left-color:#f44336} .si.gr{border-left-color:#4caf50} .si.or{border-left-color:#ff9800} .si.bl{border-left-color:#2196f3}',
        '.bar{padding:6px 16px;background:#0b1830;flex-shrink:0;display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
        '.bar input{background:#1a2d4a;color:#fff;border:1px solid #2a4060;padding:5px 10px;border-radius:4px;font-size:12px;width:280px}',
        '.bar input:focus{border-color:#4a9eff;outline:none}',
        '.inf{font-size:11px;color:#6688aa}',
        '.st{padding:4px 16px;font-size:11px;color:#6688aa;background:#0a1225;flex-shrink:0;display:flex;justify-content:space-between}',
        '.ok{color:#4caf50} .er{color:#f44336}',
        '.bd{flex:1;overflow:auto;padding:0 16px 16px}',
        '.pn{display:none} .pn.on{display:block}',
        'table{width:100%;border-collapse:collapse;font-size:12px;margin-top:4px}',
        'th{background:#1a2d4a;padding:7px 10px;text-align:left;color:#8899bb;font-weight:600;border-bottom:1px solid #2a4060;position:sticky;top:0;z-index:1;cursor:pointer;user-select:none}',
        'th:hover{background:#2a3d5a} td{padding:5px 10px;border-bottom:1px solid #152540} tr:hover{background:#152a45}',
        '.hi{color:#f44336;font-weight:700} .md{color:#ff9800;font-weight:600} .lo{color:#4caf50} .zr{color:#445566}',
        '.cat{margin-top:8px;padding:8px 12px;background:#122040;border-radius:6px;border-left:3px solid #2a5080;cursor:pointer;display:flex;justify-content:space-between}',
        '.cat:hover{background:#1a2d4a} .cat .t{font-weight:600;color:#fff;font-size:13px} .cat .c{color:#6688aa;font-size:12px}',
        '.cl{padding:4px 12px;font-size:12px;color:#8899bb;display:none;line-height:1.8}',
        '.cl.op{display:block} .cl a{display:inline-block;background:#1a2d4a;padding:2px 8px;border-radius:3px;margin:2px;font-size:11px;color:#8899bb;text-decoration:none}',
        '.cl a:hover{background:#2a3d5a;color:#fff}',
        '.cb{display:inline-block;padding:1px 6px;border-radius:3px;font-size:10px;font-weight:600;color:#fff;margin:1px 2px}',
        '.pbar{background:#1a2d4a;border-radius:3px;height:14px;width:80px;display:inline-block;vertical-align:middle;overflow:hidden}',
        '.pfill{height:100%;border-radius:3px;transition:width .3s}',
        '.pulse{display:inline-block;width:8px;height:8px;border-radius:50%;background:#f44336;animation:pulse-anim 1.2s infinite}',
        '@keyframes pulse-anim{0%{opacity:1}50%{opacity:.3}100%{opacity:1}}',
        '.mbadge{display:inline-block;padding:2px 8px;border-radius:3px;font-size:10px;font-weight:600;background:#1a3a5a;color:#8899bb}',
        '.mbadge.active{background:#1a4a3a;color:#4caf50}',
        '.stale-banner{background:#3a3000;border:1px solid #ff9800;color:#ff9800;padding:8px 16px;border-radius:4px;margin-bottom:8px;font-size:12px}',
        '.warn-tag{display:inline-block;padding:2px 8px;border-radius:3px;font-size:10px;margin:1px 0}',
        '.warn-tag.yellow{background:#3a3000;color:#ff9800}',
        '.warn-tag.red{background:#3a1020;color:#f44336}',
        '.warn-tag.green{background:#1a3a20;color:#4caf50}',
        '.spark{display:inline-block;vertical-align:middle;margin-left:8px}',
        '.ctype-btn{display:inline-block;padding:2px 8px;border-radius:3px;font-size:10px;font-weight:600;color:#fff;margin:1px;cursor:pointer;border:1px solid transparent;opacity:0.6}',
        '.ctype-btn:hover,.ctype-btn.on{opacity:1;border-color:#fff}',
        '.stem-link{display:inline-block;padding:1px 6px;border-radius:3px;font-size:9px;background:#1a3a5a;color:#4a9eff;text-decoration:none;margin-left:4px;cursor:pointer}',
        '.stem-link:hover{background:#2a5090;color:#fff}',
    ].join('\n');
    document.head.appendChild(style);

    // HTML
    document.body.innerHTML =
        '<div class="hd"><h1>Foresight PRO<small>' + NID + ' | ShippingSorter1 | by gskrzypi</small></h1>' +
        '<div style="display:flex;align-items:center;gap:12px"><div id="rr" style="padding:4px 12px;border-radius:4px;font-size:13px;font-weight:700;cursor:pointer;background:#122040;border:1px solid #2a4060" title="Kliknij aby zmienic progi">Recirc: --%</div><canvas id="sparkline" class="spark" width="150" height="28" title="Trend recirc rate"></canvas>' +
        '<a href="' + MONITOR_URL + '" target="_blank" class="b" style="text-decoration:none;color:#4a9eff">Recirc Graph</a>' +
        '<button class="b" id="editRates" title="Edytuj przepustowosci chutow">\u2699 Przepustowosci</button>' +
        '<button class="b" id="csvExport" title="Eksport CSV">\u2B07 CSV</button>' +
        '<span id="totalSlam" style="font-size:11px;color:#6688aa;padding:0 4px" title="Paczki na sorterze">Sorter: -</span></div>' +
        '<div class="hr"><span class="ck" id="ck"></span>' +
        '<button class="b on" id="r1">1 min</button><button class="b" id="r2">2 min</button><button class="b" id="r5">5 min</button>' +
        '<button class="b" id="rf">Refresh</button><button class="b" id="fs" title="Fullscreen">\u26F6</button><button class="b" id="dm" title="Zmien motyw">\uD83C\uDFA8</button><button class="b rd" id="cx">X</button></div></div>' +
        '<div class="tabs"><button class="tab on" id="t1">Recirc / Stacking Filters</button><button class="tab" id="t2">Nieaktywne Chutes</button><button class="tab" id="t3">Analiza Chut\u00F3w</button><button class="tab" id="t4">Mapa Sortera</button></div>' +
        '<div class="sm" id="sm"></div>' +
        '<div class="bar"><input type="text" id="q" placeholder="Szukaj stacking filter, chute..."><span class="inf" id="fi"></span>' +
        '<button class="b" id="cc">Clear</button><button class="b" id="rc">Tylko recirc > 0</button><button class="b" id="fp">Tylko rekomendacje</button>' +
        '<span id="ctypeFilters" style="display:none;margin-left:4px"></span></div>' +
        '<div class="st"><span>Status: <span id="ss">Loading...</span></span><span>Updated: <span id="tt">-</span></span></div>' +
        '<div class="bd"><div class="pn on" id="p1"><table><thead id="th"></thead><tbody id="tb"></tbody></table></div>' +
        '<div class="pn" id="p2"><div id="em"></div></div><div class="pn" id="p3"></div><div class="pn" id="p4"></div></div>';

    applyTheme(currentTheme);

    // Helpers
    function cc(v){if(!v||v===0)return'zr';if(v>500)return'hi';if(v>100)return'md';return'lo';}
    function gp(p,id){if(!p)return 0;for(var i=0;i<p.length;i++)if(p[i].id===id)return p[i].count||0;return 0;}
    function fc(c){if(!c)return'-';var d=new Date(c);return d.toLocaleDateString('pl-PL')+' '+d.toLocaleTimeString('pl-PL',{hour:'2-digit',minute:'2-digit'});}
    function fn(v){return(!v||v===0)?'-':v;}
    function fs(s,r){if(!s&&!r)return'<span class="zr">-</span>';var h='<span class="'+cc(s)+'">'+(s||0)+'</span>';if(r)h+=' <span class="hi">('+r+')</span>';return h;}
    function csf(raw){if(!raw)return null;var i=raw.indexOf('+');return i>-1?raw.substring(i+1):raw;}
    function ct(n){if(n.indexOf('F-A')===0)return'F-A';if(n.indexOf('F-B')===0)return'F-B';if(n.indexOf('F-C')===0)return'F-C';if(n.indexOf('FST')===0)return'FST';if(n.indexOf('BG_')===0)return'BG';if(n.indexOf('BOX')===0)return'BOX';if(n.indexOf('OB')===0)return'OB';if(n.indexOf('KO')===0)return'KO';return'Inne';}
    function tl(c){return'https://trans-logistics-eu.amazon.com/sortcenter/tantei?nodeId='+NID+'&searchType=Container&searchId='+encodeURIComponent(c);}
    function stemLink(sf){return'https://stem-eu.corp.amazon.com/node/'+NID+'/equipment?search='+encodeURIComponent(sf);}
    function fmtCpt(minutes){
        if(minutes>=999)return'<span class="zr">-</span>';
        if(minutes<=0)return'<span class="zr">-</span>';
        var h=Math.floor(minutes/60);
        var m=minutes%60;
        var txt=h>0?(h+'h '+m+'min'):(m+' min');
        if(minutes<=5)return'<span class="hi">\uD83D\uDD25 '+txt+'</span>';
        if(minutes<=30)return'<span class="md">\u23F0 '+txt+'</span>';
        return'<span class="lo">'+txt+'</span>';
    }

    setInterval(function(){var e=document.getElementById('ck');if(e){var d=new Date();e.textContent=d.toLocaleTimeString('pl-PL')+' '+d.toLocaleDateString('pl-PL');}},1000);

    // Sparkline renderer
    function drawSparkline(history) {
        var canvas = document.getElementById('sparkline');
        if (!canvas || !history.length) return;
        var ctx = canvas.getContext('2d');
        var w = canvas.width, h = canvas.height;
        ctx.clearRect(0, 0, w, h);
        var max = Math.max.apply(null, history.concat([1]));
        var step = w / Math.max(history.length - 1, 1);
        ctx.beginPath();
        ctx.strokeStyle = history[history.length - 1] >= threshAlarm ? '#f44336' : (history[history.length - 1] >= threshWarn ? '#ff9800' : '#4caf50');
        ctx.lineWidth = 1.5;
        for (var i = 0; i < history.length; i++) {
            var x = i * step;
            var y = h - (history[i] / max) * (h - 4) - 2;
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        var lastX = (history.length - 1) * step;
        var lastY = h - (history[history.length - 1] / max) * (h - 4) - 2;
        ctx.beginPath();
        ctx.arc(lastX, lastY, 2.5, 0, Math.PI * 2);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fill();
        // Set tooltip with all values
        var vals = [];
        for (var vi = 0; vi < history.length; vi++) vals.push(history[vi] + '%');
        canvas.title = 'Trend recirc: ' + vals.join(' → ') + ' (ostatnie ' + history.length + ' odczytow)';
    }

    // Alarm beep
    function playAlarmBeep() {
        try {
            var ac = new (window.AudioContext || window.webkitAudioContext)();
            var osc = ac.createOscillator();
            var gain = ac.createGain();
            osc.connect(gain);
            gain.connect(ac.destination);
            osc.frequency.value = 880;
            osc.type = 'square';
            gain.gain.value = 0.15;
            osc.start();
            osc.stop(ac.currentTime + 0.3);
            setTimeout(function() {
                var osc2 = ac.createOscillator();
                osc2.connect(gain);
                osc2.frequency.value = 1100;
                osc2.type = 'square';
                osc2.start();
                osc2.stop(ac.currentTime + 0.3);
            }, 400);
        } catch(e) {}
    }

    // Chute type summary for analysis tab
    function getChuteTypeSummary(parsed) {
        var summary = {'F-A':{'active':0,'inactive':0,'mirror':0},'F-B':{'active':0,'inactive':0,'mirror':0},'F-C':{'active':0,'inactive':0,'mirror':0},'BG':{'active':0,'inactive':0,'mirror':0},'BOX':{'active':0,'inactive':0,'mirror':0},'OB':{'active':0,'inactive':0,'mirror':0}};
        if (!parsed) return summary;
        for (var i = 0; i < parsed.rows.length; i++) {
            var row = parsed.rows[i];
            var isMirror = (row.chutes || []).length > 1;
            for (var j = 0; j < (row.chutes || []).length; j++) {
                var t = classifyChute(row.chutes[j]);
                if (summary[t]) {
                    summary[t].active++;
                    if (isMirror) summary[t].mirror++;
                }
            }
        }
        for (var k = 0; k < (parsed.empty || []).length; k++) {
            var parts = parsed.empty[k].split(', ');
            for (var p = 0; p < parts.length; p++) {
                var t2 = classifyChute(parts[p].trim());
                if (t2 === 'FST') t2 = 'F-A';
                if (summary[t2]) summary[t2].inactive++;
            }
        }
        return summary;
    }

    // CSV export
    function exportCSV() {
        if (!lastParsed) return;
        var rows = analyzeChutes(lastParsed);
        var csv = 'Stacking Filter;Chutes;Typ;Ilosc chutow;Przepustowosc (pph);Wolumen 60min;Wykorzystanie (%);Mirror;Recirc;CPT Godzina;CPT (min)\n';
        for (var i = 0; i < rows.length; i++) {
            var r = rows[i];
            var types = [];
            for (var t in r.typeCounts) { if (r.typeCounts[t] > 0) types.push(r.typeCounts[t] + 'x' + t); }
            var cptStr = r.cpt ? new Date(r.cpt).toLocaleString('pl-PL') : '-';
            csv += r.sf + ';' + r.chutes.join(', ') + ';' + types.join(', ') + ';' + r.totalChutes + ';' + r.estimatedThroughput + ';' + r.v60 + ';' + Math.round(r.utilizationPct) + ';' + (r.isMirror ? 'TAK' : 'NIE') + ';' + r.recircCount + ';' + cptStr + ';' + (r.cptMinutes >= 999 ? '-' : r.cptMinutes) + '\n';
        }
        var blob = new Blob(['\uFEFF' + csv], {type: 'text/csv;charset=utf-8;'});
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = 'foresight_analiza_' + new Date().toISOString().slice(0, 10) + '.csv';
        a.click();
        URL.revokeObjectURL(url);
    }

    function gql(op,vars,cb){
        GM_xmlhttpRequest({method:'POST',url:GQL,headers:{'Content-Type':'application/json','Accept':'*/*'},
            data:JSON.stringify({query:QUERY,operationName:op,variables:vars}),
            onload:function(r){if(r.status===200){try{cb(null,JSON.parse(r.responseText));}catch(e){cb('JSON err',null);}}else cb('HTTP '+r.status,null);},
            onerror:function(){cb('VPN?',null);}});
    }

    // Parse — identical to working v8
    function parse(data){
        var R={rows:[],empty:[],notPlugged:[],totalRecirc:0,totalSlam:0};
        if(!data||!data.data||!data.data.facilityProjections)return R;
        var edges=data.data.facilityProjections.destinations.edges;
        if(!edges||!edges.length)return R;
        var sorter=edges[0].vertex;
        if(!sorter||!sorter.destinations)return R;
        R.totalRecirc=gp(sorter.packages,'RECIRC');
        R.totalSlam=gp(sorter.packages,'POST_SLAM_PRE_DIVERT');
        var loose={};
        var lp=sorter.loosePackages&&sorter.loosePackages.loosePackages60min;
        if(lp){for(var k=0;k<lp.length;k++){var c=csf(lp[k].stackingFilter);if(c)loose[c]=lp[k].count||0;}}
        var sfMap={};
        var ce=sorter.destinations.edges;
        for(var i=0;i<ce.length;i++){
            var ch=ce[i].vertex;if(!ch)continue;
            var slam=gp(ch.packages,'POST_SLAM_PRE_DIVERT')||gp(ch.packages,'RECEIVED_SLAM');
            var rec=gp(ch.packages,'RECIRC')||gp(ch.packages,'RECEIVED_SLAM_RECIRC');
            var v15=gp(ch.packages,'NEXT_15_MIN');
            var v30=gp(ch.packages,'NEXT_30_MIN');
            var resources=ch.destinations&&ch.destinations.edges;
            var rn=[],sf=null,v60=0,v120=0,v240=0;
            if(resources){
                var firstSf=null;
                for(var j=0;j<resources.length;j++){var rv=resources[j].vertex;if(rv&&rv.stackingFilter){firstSf=csf(rv.stackingFilter);break;}}
                sf=firstSf;
                for(var j2=0;j2<resources.length;j2++){
                    var rv2=resources[j2].vertex;if(!rv2||!rv2.name)continue;
                    var rSf=rv2.stackingFilter?csf(rv2.stackingFilter):null;
                    if(rSf===sf)rn.push(rv2.name);
                    else if(!rSf)R.empty.push(rv2.name);
                }
                for(var j3=0;j3<resources.length;j3++){
                    var rv3=resources[j3].vertex;if(!rv3||!rv3.packages)continue;
                    var r3sf=rv3.stackingFilter?csf(rv3.stackingFilter):null;
                    if(r3sf===sf){
                        var rp=rv3.packages;
                        for(var ri=0;ri<rp.length;ri++){
                            if(rp[ri].id==='STACKING_FILTERS_60_MIN')v60=rp[ri].count||0;
                            else if(rp[ri].id==='STACKING_FILTERS_120_MIN')v120=rp[ri].count||0;
                            else if(rp[ri].id==='STACKING_FILTERS_240_MIN')v240=rp[ri].count||0;
                        }
                        break;
                    }
                }
            }
            var label=rn.length>0?rn.join(', '):ch.name;
            var hasData=slam>0||rec>0||v15>0||v30>0||v60>0||v120>0||v240>0;
            if(!sf&&!hasData){R.empty.push(label);continue;}
            if(!sf)sf='(brak filtra)';
            if(!sfMap[sf]){sfMap[sf]={sf:sf,chutes:[],slam:slam,rec:rec,recirc:loose[sf]||0,v15:v15,v30:v30,v60:v60,v120:v120,v240:v240,cpt:ch.criticalPullTime};}
            var parts=label.split(', ');
            for(var pi=0;pi<parts.length;pi++){var pn=parts[pi].trim();if(pn&&sfMap[sf].chutes.indexOf(pn)===-1)sfMap[sf].chutes.push(pn);}
            if(ch.criticalPullTime&&!sfMap[sf].cpt)sfMap[sf].cpt=ch.criticalPullTime;
        }
        for(var lk in loose){if(!sfMap[lk])R.notPlugged.push({sf:lk,recirc:loose[lk]});else sfMap[lk].recirc=loose[lk];}
        for(var key in sfMap)R.rows.push(sfMap[key]);
        return R;
    }

    // Sort
    function srt(rows,col,asc){return rows.slice().sort(function(a,b){var va=a[col],vb=b[col];if(typeof va==='string')return asc?va.localeCompare(vb):vb.localeCompare(va);return asc?((va||0)-(vb||0)):((vb||0)-(va||0));});}

    // Render recirc
    function rRec(P,q){
        var th=document.getElementById('th'),tb=document.getElementById('tb'),sm=document.getElementById('sm'),fi=document.getElementById('fi');
        var cols=[{i:'sf',l:'Stacking Filter'},{i:'chutes',l:'Chutes'},{i:'slam',l:'SLAM (recirc)'},{i:'v15',l:'15 min'},{i:'v30',l:'30 min'},{i:'v60',l:'60 min'},{i:'v120',l:'120 min'},{i:'v240',l:'240 min'},{i:'cpt',l:'CPT'}];
        var h='<tr>';for(var c=0;c<cols.length;c++){var ar=(cols[c].i===sortCol)?(sortAsc?' &#9650;':' &#9660;'):'';h+='<th data-c="'+cols[c].i+'">'+cols[c].l+ar+'</th>';}
        th.innerHTML=h+'</tr>';
        var ths=th.querySelectorAll('th');
        for(var t=0;t<ths.length;t++){ths[t].onclick=function(){var col=this.getAttribute('data-c');if(col==='chutes')col='sf';if(sortCol===col)sortAsc=!sortAsc;else{sortCol=col;sortAsc=false;}doRender();};}
        var all=P.rows.slice();
        for(var np=0;np<P.notPlugged.length;np++)all.push({sf:P.notPlugged[np].sf,chutes:['(nie wpiete)'],slam:0,rec:0,recirc:P.notPlugged[np].recirc,v15:0,v30:0,v60:0,v120:0,v240:0,cpt:null});
        q=(q||'').toLowerCase();var fl=[];
        for(var i=0;i<all.length;i++){var r=all[i];if(q){var cs2=(r.chutes||[]).join(', ').toLowerCase();var cptStr=fc(r.cpt).toLowerCase();if(r.sf.toLowerCase().indexOf(q)===-1&&cs2.indexOf(q)===-1&&cptStr.indexOf(q)===-1)continue;}if(filterRecirc&&(r.recirc||0)===0&&(r.rec||0)===0)continue;fl.push(r);}
        fl=srt(fl,sortCol,sortAsc);
        sm.innerHTML='<div class="si re"><div class="l">Recirc (sorter)</div><div class="n">'+P.totalRecirc+'</div></div><div class="si or"><div class="l">Nie wpiete</div><div class="n">'+P.notPlugged.length+'</div></div><div class="si bl"><div class="l">Stacking Filters</div><div class="n">'+fl.length+' / '+all.length+'</div></div><div class="si gr"><div class="l">Nieaktywne</div><div class="n">'+P.empty.length+'</div></div>';
        fi.textContent=fl.length+' wynikow'+(q?' dla "'+q+'"':'')+(filterRecirc?' (recirc>0)':'');
        var html='';
        for(var j=0;j<fl.length;j++){var row=fl[j];var chuteLinks=[];for(var cl2=0;cl2<(row.chutes||[]).length;cl2++){var cn=row.chutes[cl2];var ctp=classifyChute(cn);var clr=CHUTE_COLORS[ctp]||'#607d8b';chuteLinks.push('<a href="'+tl(cn)+'" target="_blank" class="cb" style="background:'+clr+';text-decoration:none;color:#fff;cursor:pointer" title="Troubleshoot: '+cn+'">'+cn+'</a>');}var cs3=chuteLinks.join(' ');var isNP=(row.chutes||[]).join('').indexOf('nie wpiete')>-1,isR=(row.recirc||0)>0||(row.rec||0)>0;var bg=isNP?'background:#1a1020':(isR?'background:#1a1525':'');
            var recVal=row.recirc||row.rec||0;var slamVal=row.slam||0;var slamHtml='';if(!slamVal&&!recVal){slamHtml='<span class="zr">-</span>';}else{slamHtml='<span class="'+cc(slamVal)+'">'+(slamVal||0)+'</span>';if(recVal){var rbW=Math.min(recVal/50*100,100);var rbC=recVal>30?'#f44336':(recVal>10?'#ff9800':'#ffeb3b');slamHtml+=' <div class="pbar" style="width:50px"><div class="pfill" style="width:'+rbW+'%;background:'+rbC+'"></div></div> <span class="hi">('+recVal+')</span>';}}
            html+='<tr style="'+bg+'"><td style="font-weight:600;color:#fff;max-width:250px;word-break:break-all">'+row.sf+(isNP?' <span style="color:#f44;font-size:10px">NIE WPIETE</span>':'')+'</td><td style="max-width:300px;word-break:break-all">'+cs3+'</td><td>'+slamHtml+'</td><td class="'+cc(row.v15)+'">'+fn(row.v15)+'</td><td class="'+cc(row.v30)+'">'+fn(row.v30)+'</td><td class="'+cc(row.v60)+'">'+fn(row.v60)+'</td><td class="'+cc(row.v120)+'">'+fn(row.v120)+'</td><td class="'+cc(row.v240)+'">'+fn(row.v240)+'</td><td style="font-size:11px">'+fc(row.cpt)+'</td></tr>';}
        if(!html)html='<tr><td colspan="9" style="text-align:center;padding:20px;color:#6688aa">Brak wynikow</td></tr>';
        tb.innerHTML=html;
    }

    // Render empty
    function rEmp(P,q){
        var el=document.getElementById('em'),sm=document.getElementById('sm'),fi=document.getElementById('fi');
        q=(q||'').toLowerCase();
        var cats={},ord=['F-A','F-B','F-C','FST','BG','BOX','OB','KO','Inne'];
        for(var o=0;o<ord.length;o++)cats[ord[o]]=[];
        for(var i=0;i<P.empty.length;i++){var parts=P.empty[i].split(', ');for(var p=0;p<parts.length;p++){var pt=parts[p].trim();if(q&&pt.toLowerCase().indexOf(q)===-1)continue;var c2=ct(pt);if(!cats[c2])cats[c2]=[];cats[c2].push(pt);}}
        var tot=0;for(var c3 in cats)tot+=cats[c3].length;
        sm.innerHTML='<div class="si re"><div class="l">Nieaktywne total</div><div class="n">'+P.empty.length+'</div></div>';
        for(var ci=0;ci<ord.length;ci++){if(cats[ord[ci]].length>0)sm.innerHTML+='<div class="si"><div class="l">'+ord[ci]+'</div><div class="n">'+cats[ord[ci]].length+'</div></div>';}
        fi.textContent=tot+' chutes'+(q?' dla "'+q+'"':'');
        var html='';
        for(var k=0;k<ord.length;k++){var cat=ord[k],items=cats[cat];if(!items.length)continue;items.sort();var cid='zc'+k;
            html+='<div class="cat" data-cid="'+cid+'"><span class="t">'+cat+'</span><span class="c">'+items.length+' chutes &#9660;</span></div><div class="cl" id="'+cid+'">';
            for(var m=0;m<items.length;m++)html+='<a href="'+tl(items[m])+'" target="_blank">'+items[m]+' &#8599;</a>';
            html+='</div>';}
        if(!html)html='<div style="text-align:center;padding:20px;color:#6688aa">Brak</div>';
        el.innerHTML=html;
        var ch2=el.querySelectorAll('.cat');
        for(var x=0;x<ch2.length;x++){ch2[x].onclick=function(){var lid=this.getAttribute('data-cid');var list=document.getElementById(lid);if(list)list.className=list.className.indexOf('op')>-1?'cl':'cl op';};}
    }

    // Render analysis tab
    function rAnalysis(P, q) {
        var el = document.getElementById('p3'), sm = document.getElementById('sm'), fi = document.getElementById('fi');
        if (!P) { el.innerHTML = '<div style="text-align:center;padding:40px;color:#6688aa">\u0141adowanie danych...</div>'; return; }
        var rows = analyzeChutes(P);
        q = (q || '').toLowerCase();
        var filtered = [];
        for (var i = 0; i < rows.length; i++) {
            var r = rows[i];
            if (q) {
                var match = r.sf.toLowerCase().indexOf(q) > -1;
                if (!match) { for (var ci = 0; ci < r.chutes.length; ci++) { if (r.chutes[ci].toLowerCase().indexOf(q) > -1) { match = true; break; } } }
                if (!match) continue;
            }
            if (filterProblems && !r.mirrorCandidate && !r.mirrorRemoveCandidate && r.utilizationPct <= 80) continue;
            if (filterChuteType) {
                var hasType = false;
                for (var fi2 = 0; fi2 < r.chutes.length; fi2++) { if (classifyChute(r.chutes[fi2]) === filterChuteType) { hasType = true; break; } }
                if (!hasType) continue;
            }
            filtered.push(r);
        }
        // Sort
        filtered.sort(function(a, b) {
            var va = a[analysisSortCol], vb = b[analysisSortCol];
            if (typeof va === 'string') return analysisSortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
            return analysisSortAsc ? ((va || 0) - (vb || 0)) : ((vb || 0) - (va || 0));
        });
        // Summary
        var probCount = 0, utilSum = 0;
        for (var s = 0; s < rows.length; s++) {
            utilSum += rows[s].utilizationPct;
            if (rows[s].mirrorCandidate || rows[s].mirrorRemoveCandidate || rows[s].utilizationPct > 80) probCount++;
        }
        var avgUtil = rows.length > 0 ? Math.round(utilSum / rows.length) : 0;
        // Chute type summary
        var cts = getChuteTypeSummary(P);
        var summaryTypes = ['F-A','F-B','F-C','BG','BOX','OB'];
        sm.innerHTML = '<div class="si bl"><div class="l">Stacking Filters</div><div class="n">' + rows.length + '</div></div>' +
            '<div class="si ' + (probCount > 0 ? 're' : 'gr') + '"><div class="l">Problemy</div><div class="n">' + probCount + '</div></div>' +
            '<div class="si or"><div class="l">\u015Ar. wykorzystanie</div><div class="n">' + avgUtil + '%</div></div>';
        for (var st2 = 0; st2 < summaryTypes.length; st2++) {
            var sType = summaryTypes[st2];
            var sData = cts[sType];
            if (sData.active > 0 || sData.inactive > 0) {
                sm.innerHTML += '<div class="si" style="border-left-color:' + (CHUTE_COLORS[sType] || '#2a5080') + '"><div class="l">' + sType + '</div><div class="n">' + sData.active + '<span style="font-size:11px;color:#6688aa">/' + sData.inactive + '</span></div><div class="l">' + sData.mirror + ' mirror</div></div>';
            }
        }
        fi.textContent = filtered.length + ' wynik\u00F3w' + (q ? ' dla "' + q + '"' : '') + (filterProblems ? ' (rekomendacje)' : '');
        // Stale data banner
        var html = '';
        if (staleData) html += '<div class="stale-banner">\u26A0 Dane nieaktualne \u2014 wy\u015Bwietlane ostatnie poprawne dane</div>';
        // Table
        var cols = [
            {i: 'sf', l: 'Stacking Filter'},
            {i: 'chutes', l: 'Chutes'},
            {i: 'totalChutes', l: 'Ilo\u015B\u0107'},
            {i: 'estimatedThroughput', l: 'Przepust. (pph)'},
            {i: 'v60', l: 'Wolumen 60min'},
            {i: 'v120', l: 'Wolumen 120min'},
            {i: 'utilizationPct', l: 'Wykorzystanie'},
            {i: 'recircCount', l: 'Recirc'},
            {i: 'cpt', l: 'CPT Godzina'},
            {i: 'isMirror', l: 'Mirror'},
            {i: 'cptMinutes', l: 'CPT'},
            {i: 'recoScore', l: 'Rekomendacja'}
        ];
        html += '<table><thead><tr>';
        for (var c = 0; c < cols.length; c++) {
            var ar = (cols[c].i === analysisSortCol) ? (analysisSortAsc ? ' \u25B2' : ' \u25BC') : '';
            html += '<th data-ac="' + cols[c].i + '">' + cols[c].l + ar + '</th>';
        }
        html += '</tr></thead><tbody>';
        for (var j = 0; j < filtered.length; j++) {
            var row = filtered[j];
            // Row background: critical = recirc + close CPT, then throughput-based
            var bg = '';
            var borderLeft = '';
            if (row.hasRecirc && row.cptMinutes <= 15 && row.cptMinutes < 999) { bg = 'background:#3a1020'; borderLeft = 'border-left:3px solid #f44336'; }
            else if (row.hasRecirc) { bg = 'background:#1a1525'; borderLeft = 'border-left:3px solid #f44336'; }
            else if (row.estimatedThroughput < 200) bg = 'background:#2a1020';
            else if (row.estimatedThroughput < 400) bg = 'background:#2a2010';
            // SF name + recirc dot (pulse only for critical) + STEM link + notes
            var sfHtml = '<span style="font-weight:700;color:#fff;font-size:13px">' + row.sf + '</span>';
            sfHtml += '<a href="' + stemLink(row.sf) + '" target="_blank" class="stem-link" title="Otworz w STEM">STEM</a>';
            if (row.hasRecirc && row.cptMinutes <= 15 && row.cptMinutes < 999) {
                sfHtml += ' <span class="pulse" title="KRYTYCZNE - recyrkulacja + bliski CPT"></span>';
            } else if (row.hasRecirc) {
                sfHtml += ' <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#f44336" title="Aktywna recyrkulacja"></span>';
            }
            // Chute badges
            var badgesHtml = '';
            if (row.chutes.length === 0) {
                badgesHtml = '<span style="color:#6688aa;font-style:italic">brak chut\u00F3w</span>';
            } else {
                for (var bi = 0; bi < row.chutes.length; bi++) {
                    var cType = classifyChute(row.chutes[bi]);
                    var cColor = CHUTE_COLORS[cType] || '#607d8b';
                    badgesHtml += '<a href="' + tl(row.chutes[bi]) + '" target="_blank" class="cb" style="background:' + cColor + ';text-decoration:none;color:#fff;cursor:pointer" title="Troubleshoot: ' + row.chutes[bi] + '">' + row.chutes[bi] + '</a>';
                }
            }
            // Utilization bar
            var pct = Math.min(row.utilizationPct, 150);
            var barColor = row.utilizationPct > 100 ? '#f44336' : (row.utilizationPct > 80 ? '#ff9800' : '#4caf50');
            var utilHtml = '<div class="pbar"><div class="pfill" style="width:' + Math.min(pct, 100) + '%;background:' + barColor + '"></div></div> ' +
                '<span style="font-size:11px;color:' + barColor + '">' + Math.round(row.utilizationPct) + '%</span>';
            // Mirror badge with colored background
            var mirrorHtml = '';
            if (row.isMirror) {
                mirrorHtml = '<span class="mbadge" style="background:#1a4a3a;color:#4caf50;border:1px solid #4caf50">\uD83D\uDD00 Mirror (' + row.totalChutes + 'x)</span>';
            } else {
                mirrorHtml = '<span class="mbadge" style="background:#1a2030;color:#556">' + row.totalChutes + 'x</span>';
            }
            // Recommendations
            var recoHtml = '';
            if (row.mirrorCandidate) recoHtml += '<span class="warn-tag green">\u2795 Kandydat na mirror (F-A)</span> ';
            if (row.mirrorRemoveCandidate) recoHtml += '<span class="warn-tag yellow">\u26A0 Niski wolumen \u2014 rozwa\u017C usuni\u0119cie mirrora</span> ';
            if (row.warningLevel === 'exceeded') recoHtml += '<span class="warn-tag red">\uD83D\uDD34 Przekroczony limit</span>';
            else if (row.warningLevel === 'approaching') recoHtml += '<span class="warn-tag yellow">\u26A0 Zbli\u017Ca si\u0119 do limitu</span>';
            // Recirc count with mini bar
            var recircHtml = '';
            if (row.recircCount > 0) {
                var recircBarW = Math.min(row.recircCount / 50 * 100, 100);
                var recircBarColor = row.recircCount > 30 ? '#f44336' : (row.recircCount > 10 ? '#ff9800' : '#ffeb3b');
                recircHtml = '<div class="pbar" style="width:50px"><div class="pfill" style="width:' + recircBarW + '%;background:' + recircBarColor + '"></div></div> <span class="hi">' + row.recircCount + '</span>';
            } else {
                recircHtml = '<span class="zr">-</span>';
            }
            // Time to fill replaced with CPT date+time
            var cptDateHtml = fc(row.cpt);
            if (!recoHtml) recoHtml = '<span style="color:#445566">-</span>';
            html += '<tr style="' + bg + ';' + borderLeft + '">' +
                '<td>' + sfHtml + '</td>' +
                '<td style="max-width:300px;word-break:break-all">' + badgesHtml + '</td>' +
                '<td>' + row.totalChutes + '</td>' +
                '<td>' + row.estimatedThroughput + '</td>' +
                '<td class="' + cc(row.v60) + '">' + fn(row.v60) + '</td>' +
                '<td class="' + cc(row.v120) + '">' + fn(row.v120) + '</td>' +
                '<td>' + utilHtml + '</td>' +
                '<td>' + recircHtml + '</td>' +
                '<td style="font-size:11px">' + cptDateHtml + '</td>' +
                '<td>' + mirrorHtml + '</td>' +
                '<td>' + fmtCpt(row.cptMinutes) + '</td>' +
                '<td>' + recoHtml + '</td></tr>';
        }
        if (filtered.length === 0) html += '<tr><td colspan="12" style="text-align:center;padding:20px;color:#6688aa">Brak wynik\u00F3w</td></tr>';
        html += '</tbody></table>';
        el.innerHTML = html;
        // Wire sort headers
        var ths = el.querySelectorAll('th[data-ac]');
        for (var ti = 0; ti < ths.length; ti++) {
            ths[ti].onclick = function() {
                var col = this.getAttribute('data-ac');
                if (col === 'chutes') return;
                if (analysisSortCol === col) analysisSortAsc = !analysisSortAsc;
                else { analysisSortCol = col; analysisSortAsc = false; }
                doRender();
            };
        }
    }

    // Render heatmap
    function rHeatmap(P) {
        var el = document.getElementById('p4'), sm = document.getElementById('sm'), fi = document.getElementById('fi');
        if (!P) { el.innerHTML = '<div style="text-align:center;padding:40px;color:#6688aa">\u0141adowanie danych...</div>'; return; }
        sm.innerHTML = '<div class="si re"><div class="l">Recirc (sorter)</div><div class="n">' + P.totalRecirc + '</div></div><div class="si bl"><div class="l">Aktywne SF</div><div class="n">' + P.rows.length + '</div></div><div class="si gr"><div class="l">Nieaktywne</div><div class="n">' + P.empty.length + '</div></div>';
        fi.textContent = 'Mapa sortera - kolorowe chutes wg recyrkulacji';
        // Build chute map: chuteName → {sf, recirc, type}
        var chuteMap = {};
        for (var i = 0; i < P.rows.length; i++) {
            var row = P.rows[i];
            var rec = (row.recirc || 0) + (row.rec || 0);
            for (var j = 0; j < (row.chutes || []).length; j++) {
                var cn = row.chutes[j];
                chuteMap[cn] = {sf: row.sf, recirc: rec, type: classifyChute(cn), v60: row.v60 || 0};
            }
        }
        // Group by type
        var groups = {'F-A':[],'F-B':[],'F-C':[],'BOX':[],'BG':[],'OB':[]};
        for (var cn2 in chuteMap) { var g = chuteMap[cn2].type; if (groups[g]) groups[g].push({name: cn2, data: chuteMap[cn2]}); }
        // Add inactive chutes
        for (var k = 0; k < (P.empty || []).length; k++) {
            var parts = P.empty[k].split(', ');
            for (var p = 0; p < parts.length; p++) {
                var pt = parts[p].trim();
                var gt = classifyChute(pt);
                if (gt === 'FST') gt = 'F-A';
                if (groups[gt]) groups[gt].push({name: pt, data: {sf: '', recirc: -1, type: gt, v60: 0}});
            }
        }
        // Sort each group
        var typeOrder = ['F-A','F-B','F-C','BOX','BG','OB'];
        var html = '<div style="padding:8px">';
        for (var ti2 = 0; ti2 < typeOrder.length; ti2++) {
            var tp = typeOrder[ti2];
            var items = groups[tp];
            if (!items || !items.length) continue;
            items.sort(function(a, b) { return a.name.localeCompare(b.name); });
            html += '<div style="margin-bottom:12px"><div style="font-weight:600;color:' + (CHUTE_COLORS[tp] || '#fff') + ';font-size:13px;margin-bottom:4px">' + tp + ' (' + items.length + ')</div><div style="display:flex;flex-wrap:wrap;gap:3px">';
            for (var m = 0; m < items.length; m++) {
                var it = items[m];
                var bgColor, txtColor;
                if (it.data.recirc < 0) { bgColor = '#1a1a2a'; txtColor = '#445566'; } // inactive
                else if (it.data.recirc > 20) { bgColor = '#5a1020'; txtColor = '#f44336'; }
                else if (it.data.recirc > 5) { bgColor = '#3a2a00'; txtColor = '#ff9800'; }
                else if (it.data.recirc > 0) { bgColor = '#2a2a00'; txtColor = '#ffeb3b'; }
                else { bgColor = '#0a2a10'; txtColor = '#4caf50'; }
                var tooltip = it.data.sf ? (it.name + ' | ' + it.data.sf + ' | Recirc: ' + it.data.recirc + ' | Vol60: ' + it.data.v60) : (it.name + ' (nieaktywny)');
                html += '<a href="' + tl(it.name) + '" target="_blank" style="display:inline-block;padding:3px 6px;border-radius:3px;font-size:9px;font-weight:600;background:' + bgColor + ';color:' + txtColor + ';text-decoration:none;cursor:pointer;border:1px solid ' + txtColor + '33" title="' + tooltip + '">' + it.name + '</a>';
            }
            html += '</div></div>';
        }
        html += '<div style="margin-top:12px;font-size:11px;color:#6688aa">Legenda: <span style="color:#4caf50">\u25CF ok</span> <span style="color:#ffeb3b">\u25CF recirc 1-5</span> <span style="color:#ff9800">\u25CF recirc 6-20</span> <span style="color:#f44336">\u25CF recirc >20</span> <span style="color:#445566">\u25CF nieaktywny</span></div>';
        html += '</div>';
        el.innerHTML = html;
    }

    function doRender(){if(!lastParsed)return;var q=document.getElementById('q').value||'';if(activeTab==='recirc')rRec(lastParsed,q);else if(activeTab==='analysis')rAnalysis(lastParsed,q);else if(activeTab==='heatmap')rHeatmap(lastParsed);else rEmp(lastParsed,q);}

    // Events — React is dead, body was replaced, onclick works fine now
    document.getElementById('t1').onclick=function(){this.className='tab on';document.getElementById('t2').className='tab';document.getElementById('t3').className='tab';document.getElementById('t4').className='tab';document.getElementById('p1').className='pn on';document.getElementById('p2').className='pn';document.getElementById('p3').className='pn';document.getElementById('p4').className='pn';activeTab='recirc';updateChuteTypeFilters();doRender();};
    document.getElementById('t2').onclick=function(){this.className='tab on';document.getElementById('t1').className='tab';document.getElementById('t3').className='tab';document.getElementById('t4').className='tab';document.getElementById('p2').className='pn on';document.getElementById('p1').className='pn';document.getElementById('p3').className='pn';document.getElementById('p4').className='pn';activeTab='empty';updateChuteTypeFilters();doRender();};
    document.getElementById('t3').onclick=function(){this.className='tab on';document.getElementById('t1').className='tab';document.getElementById('t2').className='tab';document.getElementById('t4').className='tab';document.getElementById('p3').className='pn on';document.getElementById('p1').className='pn';document.getElementById('p2').className='pn';document.getElementById('p4').className='pn';activeTab='analysis';updateChuteTypeFilters();doRender();};
    document.getElementById('t4').onclick=function(){this.className='tab on';document.getElementById('t1').className='tab';document.getElementById('t2').className='tab';document.getElementById('t3').className='tab';document.getElementById('p4').className='pn on';document.getElementById('p1').className='pn';document.getElementById('p2').className='pn';document.getElementById('p3').className='pn';activeTab='heatmap';updateChuteTypeFilters();doRender();};
    document.getElementById('cx').onclick=function(){if(refreshTimer)clearInterval(refreshTimer);window.location.href=window.location.href;};

    // Click on recirc rate to change thresholds
    document.getElementById('rr').onclick=function(){
        var newWarn = prompt('Prog UWAGA (pomaranczowy) - aktualnie ' + threshWarn + '%:', threshWarn);
        if (newWarn !== null && !isNaN(parseInt(newWarn))) threshWarn = parseInt(newWarn);
        var newAlarm = prompt('Prog ALARM (czerwony + powiadomienie) - aktualnie ' + threshAlarm + '%:', threshAlarm);
        if (newAlarm !== null && !isNaN(parseInt(newAlarm))) threshAlarm = parseInt(newAlarm);
        saveSettings();
    };
    document.getElementById('rf').onclick=function(){fetchData();};
    document.getElementById('cc').onclick=function(){document.getElementById('q').value='';filterRecirc=false;filterProblems=false;filterChuteType=null;document.getElementById('rc').className='b';document.getElementById('fp').className='b';updateChuteTypeFilters();doRender();};
    document.getElementById('rc').onclick=function(){filterRecirc=!filterRecirc;document.getElementById('rc').className=filterRecirc?'b on':'b';doRender();};
    document.getElementById('fp').onclick=function(){filterProblems=!filterProblems;document.getElementById('fp').className=filterProblems?'b on':'b';doRender();};

    // Edit throughput rates
    document.getElementById('editRates').onclick=function(){
        var types = ['F-A','F-B','F-C','BOX','BG','OB'];
        for (var i = 0; i < types.length; i++) {
            var t = types[i];
            var val = prompt('Przepustowosc ' + t + ' (paczek/h) - aktualnie ' + CHUTE_RATES[t] + ':', CHUTE_RATES[t]);
            if (val !== null && !isNaN(parseInt(val))) CHUTE_RATES[t] = parseInt(val);
        }
        saveSettings();
        doRender();
    };

    // CSV export
    document.getElementById('csvExport').onclick=function(){ exportCSV(); };

    // Fullscreen toggle
    document.getElementById('fs').onclick=function(){
        if(!document.fullscreenElement){document.documentElement.requestFullscreen().catch(function(){});}
        else{document.exitFullscreen();}
    };

    // Theme cycle toggle
    document.getElementById('dm').onclick=function(){
        var names = Object.keys(THEMES);
        var idx = names.indexOf(currentTheme);
        currentTheme = names[(idx + 1) % names.length];
        applyTheme(currentTheme);
        this.title = 'Motyw: ' + currentTheme;
        saveSettings();
    };

    // Show chute type filters when analysis tab is active
    function updateChuteTypeFilters(){
        var el=document.getElementById('ctypeFilters');
        var fpEl=document.getElementById('fp');
        if(activeTab==='analysis'){
            el.style.display='inline';
            if(fpEl)fpEl.style.display='';
            var types=['F-A','F-B','F-C','BG','BOX','OB'];
            var html='';
            for(var i=0;i<types.length;i++){
                var t=types[i];
                var isOn=filterChuteType===t;
                html+='<span class="ctype-btn'+(isOn?' on':'')+'" data-ct="'+t+'" style="background:'+(CHUTE_COLORS[t]||'#607d8b')+'">'+t+'</span>';
            }
            el.innerHTML=html;
            var btns=el.querySelectorAll('.ctype-btn');
            for(var j=0;j<btns.length;j++){
                btns[j].onclick=function(){
                    var ct2=this.getAttribute('data-ct');
                    filterChuteType=(filterChuteType===ct2)?null:ct2;
                    updateChuteTypeFilters();
                    doRender();
                };
            }
        }else{
            el.style.display='none';
            if(fpEl)fpEl.style.display='none';
        }
    }

    function setRefresh(ms){refreshMs=ms;if(refreshTimer)clearInterval(refreshTimer);if(ms>0)refreshTimer=setInterval(fetchData,ms);
        document.getElementById('r1').className=(ms===60000)?'b on':'b';
        document.getElementById('r2').className=(ms===120000)?'b on':'b';
        document.getElementById('r5').className=(ms===300000)?'b on':'b';}
    document.getElementById('r1').onclick=function(){setRefresh(60000);};
    document.getElementById('r2').onclick=function(){setRefresh(120000);};
    document.getElementById('r5').onclick=function(){setRefresh(300000);};

    var st=null;
    document.getElementById('q').oninput=function(){if(st)clearTimeout(st);st=setTimeout(doRender,200);};

    // Fetch
    function fetchData(){
        var se=document.getElementById('ss'),te=document.getElementById('tt');
        se.textContent='Loading...';se.className='';
        gql('getFacilityProjections',{nodeId:NID},function(err,data){
            if(err){se.textContent=err;se.className='er';staleData=true;return;}
            if(data.errors){se.textContent='GQL: '+data.errors[0].message;se.className='er';staleData=true;return;}
            staleData=false;
            se.textContent='Connected';se.className='ok';
            te.textContent=new Date().toLocaleTimeString('pl-PL');
            lastParsed=parse(data);
            
            // Update total slam counter
            var tsEl = document.getElementById('totalSlam');
            if (tsEl) tsEl.textContent = 'Sorter: ' + (lastParsed.totalSlam || 0) + ' paczek';
            
            // Update recirc rate indicator
            var totalR = lastParsed.totalRecirc || 0;
            var totalS = lastParsed.totalSlam || 0;
            var rate = totalS > 0 ? Math.round((totalR / totalS) * 100) : 0;
            recircHistory.push(rate);
            if (recircHistory.length > 15) recircHistory.shift();
            drawSparkline(recircHistory);
            var rrEl = document.getElementById('rr');
            if (rrEl) {
                rrEl.textContent = 'Recirc: ' + rate + '% (' + totalR + '/' + totalS + ')';
                if (rate >= threshAlarm) {
                    rrEl.style.background = '#5a1020';
                    rrEl.style.borderColor = '#f44336';
                    rrEl.style.color = '#f44336';
                    // Browser notification
                    if (!notifSent && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                        // Find top 3 SF with highest recirc to show in notification
                        var topProblems = '';
                        if (lastParsed && lastParsed.rows) {
                            var sorted = lastParsed.rows.slice().sort(function(a,b){ return ((b.recirc||0)+(b.rec||0)) - ((a.recirc||0)+(a.rec||0)); });
                            var top3 = [];
                            for (var ti = 0; ti < Math.min(3, sorted.length); ti++) {
                                var sr = sorted[ti];
                                var rc = (sr.recirc||0) + (sr.rec||0);
                                if (rc > 0) top3.push(sr.sf + ' (' + (sr.chutes||[]).join(', ') + ') - ' + rc + ' paczek');
                            }
                            if (top3.length) topProblems = '\nSprawdz: ' + top3.join('; ');
                        }
                        new Notification('Foresight KTW3 - ALARM', {body: 'Recirc rate: ' + rate + '% (' + totalR + ' paczek)' + topProblems, icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90">🔴</text></svg>'});
                        notifSent = true;
                        playAlarmBeep();
                    }
                } else if (rate >= threshWarn) {
                    rrEl.style.background = '#3a2a00';
                    rrEl.style.borderColor = '#ff9800';
                    rrEl.style.color = '#ff9800';
                    notifSent = false;
                } else {
                    rrEl.style.background = '#0a2a10';
                    rrEl.style.borderColor = '#4caf50';
                    rrEl.style.color = '#4caf50';
                    notifSent = false;
                }
            }
            
            doRender();
        });
    }

    fetchData();
    refreshTimer=setInterval(fetchData,refreshMs);
    } // end launchDashboard
})();
