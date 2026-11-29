"""Final Android calendar-default and persistence acceptance on synthetic emulator-5556."""
import base64
import json
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ADB = r'C:\Users\CodyThomas\AppData\Local\Android\Sdk\platform-tools\adb.exe'
PROBE = r'C:\Users\CodyThomas\projects\torquecoach\reports\2026-10-21_android-webview-probe.cjs'
APP = 'com.traq.app'
SERIAL = 'emulator-5556'
MARKER = 'SYNTHETIC-TRAQ-CALENDAR-2026-10-21'
port = None

def adb(*args):
    return subprocess.check_output([ADB, '-s', SERIAL, *args], text=True, timeout=45).strip()

def evaluate(expression):
    code = base64.b64encode(expression.encode()).decode()
    return json.loads(subprocess.check_output(['node', PROBE, port, 'eval64', code], text=True, timeout=35))['result']

def wait(expression):
    for _ in range(20):
        if evaluate(expression):
            return
        time.sleep(0.5)
    raise AssertionError('Native state did not become ready: ' + expression)

def connect():
    global port
    if port:
        adb('forward', '--remove', 'tcp:' + port)
    pid = adb('shell', 'pidof', APP).split()[0]
    port = adb('forward', 'tcp:0', 'localabstract:webview_devtools_remote_' + pid)
    wait('document.readyState === "complete" && !!document.querySelector("button")')

if __name__ == '__main__':
    try:
        connect()
        assert evaluate('Capacitor.getPlatform()') == 'android'
        wait('[...document.querySelectorAll("button,a")].some(e=>e.textContent.trim()==="New Assessment")')
        evaluate('(()=>{[...document.querySelectorAll("button,a")].find(e=>e.textContent.trim()==="New Assessment").click();return true})()')
        wait('!!document.getElementById("header.date")')
        initial = evaluate('(()=>{const n=new Date();return {date:document.getElementById("header.date").value,local:[n.getFullYear(),String(n.getMonth()+1).padStart(2,"0"),String(n.getDate()).padStart(2,"0")].join("-"),zone:Intl.DateTimeFormat().resolvedOptions().timeZone}})()')
        assert initial['zone'] == 'America/Los_Angeles', initial
        assert initial['date'] == initial['local'], initial
        print('PASS actual native new assessment defaults to the Los Angeles calendar day', flush=True)
        evaluate('(()=>{const e=document.getElementById("header.client");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,' + json.dumps(MARKER) + ');e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));return e.value})()')
        wait('[...document.querySelectorAll("button")].some(e=>e.textContent.trim()==="Save"&&!e.disabled)')
        evaluate('(()=>{[...document.querySelectorAll("button")].find(e=>e.textContent.trim()==="Save").click();return true})()')
        time.sleep(1.5)
        saved = evaluate('(async()=>{const databases=await indexedDB.databases();if(!databases.some(d=>d.name==="TRAQDatabase"))throw Error("Expected app database absent");return await new Promise((resolve,reject)=>{const request=indexedDB.open("TRAQDatabase");request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const q=db.transaction("assessments","readonly").objectStore("assessments").getAll();q.onerror=()=>{db.close();reject(q.error)};q.onsuccess=()=>{const r=q.result.find(r=>r.header.client===' + json.dumps(MARKER) + ');db.close();if(!r){reject(Error("Saved record absent"));return}resolve({id:r.id,date:r.header.date,client:r.header.client})}}})})()')
        assert saved['date'] == initial['local']
        print('PASS native Save persists the local-day default with the synthetic client', flush=True)
        adb('shell', 'am', 'force-stop', APP)
        adb('shell', 'am', 'start', '-W', '-n', APP + '/.MainActivity')
        connect()
        evaluate('(()=>{const e=[...document.querySelectorAll("a")].find(e=>e.href.includes(' + json.dumps(saved['id']) + '));if(!e)throw Error("Actual saved-assessment link absent");e.click();return true})()')
        wait('!!document.getElementById("header.date")')
        recovered = evaluate('({date:document.getElementById("header.date").value,client:document.getElementById("header.client").value})')
        assert recovered == {'date': saved['date'], 'client': MARKER}, recovered
        print('PASS actual native process restart and editor reload retain the local date', flush=True)
        receipt = {'synthetic_only':True,'emulator':SERIAL,'apk_version':'v2','timezone':initial['zone'],
                   'default_date':initial['date'],'saved_record':saved,'checks_passed':3,'physical_device_verified':False}
        (ROOT/'2026-10-21_native-calendar-check.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8')
    finally:
        if port:
            adb('forward', '--remove', 'tcp:' + port)
