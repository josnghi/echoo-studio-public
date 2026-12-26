"""Run the named external auto-edit skill against three existing real clips on Windows."""
import os,json,shutil,subprocess,sys,time
from pathlib import Path
repo=Path(__file__).resolve().parents[2]
work=Path('D:/Temp/echoo-m08-aiqc-phase-a-20261115')
work.mkdir(parents=True,exist_ok=True)
skill=Path('D:/Application/antigravity automate/projects/Skills/09_Auto_Edit_And_Montage_Assembly/auto-edit-montage-assembler/scripts/auto_edit.py')
source=Path('D:/Application/Media/Echoo/Videos')
names=['scene01-video_044-candidate01.mp4','scene02-video_015-candidate01.mp4','scene04-video_008-candidate01.mp4']
for i,name in enumerate(names):
 target=work/f'clip{i+1}.mp4'
 if not target.exists(): shutil.copy2(source/name,target)
os.environ['FFMPEG_BIN']='D:/Application/ffmpeg/bin'
os.environ['PYTHONUTF8']='1'
results=[]
def call(step,args):
 start=time.perf_counter();p=subprocess.run([sys.executable,str(skill),*args],cwd=work,capture_output=True,text=True,encoding='utf-8',errors='replace')
 r={'step':step,'seconds':round(time.perf_counter()-start,3),'exitCode':p.returncode,'stdout':p.stdout,'stderr':p.stderr[-6000:]}
 results.append(r); (work/(step+'-attempt.json')).write_text(json.dumps(r,indent=2,ensure_ascii=False),encoding='utf-8')
 print(json.dumps({k:r[k] for k in ('step','seconds','exitCode')}),flush=True)
 if p.returncode: print(p.stderr[-2500:],flush=True);sys.exit(1)
step=sys.argv[1] if len(sys.argv)>1 else 'all'
if step in ('all','inventory'):
 call('inventory',['inventory',*[str(work/f'clip{i+1}.mp4') for i in range(3)],'--out',str(work/'inventory.json')])
if step in ('all','plan'):
 call('plan',['plan',str(work/'inventory.json'),'--out',str(work/'edl.json'),'--max-shot','3','--width','720','--height','1280','--transition','fade','--trans-dur','0.25'])
 edl=json.loads((work/'edl.json').read_text(encoding='utf-8'))
 (work/'caption tiếng Việt.srt').write_text('1\n00:00:00,250 --> 00:00:02,500\nTiểu Hoa dạo biển.\n',encoding='utf-8')
 edl['captions']={'srt':str(work/'caption tiếng Việt.srt'),'font':'Arial','font_size':13,'margin_v':66}
 edl['loudness_lufs']=-14.0
 (work/'edl.json').write_text(json.dumps(edl,indent=2,ensure_ascii=False),encoding='utf-8')
if step in ('all','render'):call('render',['render',str(work/'edl.json'),'--out',str(work/'rough-cut.mp4')])
if step in ('all','qc'):call('qc',['qc',str(work/'edl.json'),str(work/'rough-cut.mp4'),'--out',str(work/'qc')])
