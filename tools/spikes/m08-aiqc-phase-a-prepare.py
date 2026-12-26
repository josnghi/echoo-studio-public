"""Phase A local evidence preparation; existing media only."""
import json, subprocess
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
root=Path(__file__).resolve().parents[2]
work=root/'tmp/m08-aiqc-phase-a'
source=Path('D:/Application/Media/Echoo/Videos/scene01-video_044-candidate01.mp4')
ff='D:/Application/ffmpeg/bin/ffmpeg.exe'
(work/'context').mkdir(parents=True,exist_ok=True)
frame_specs=[('f1.png',source.name,0.5),('f2.png','scene02-video_015-candidate01.mp4',2.0),('f3.png',source.name,3.5),('f4.png','scene04-video_008-candidate01.mp4',2.0)]
for name,clip,t in frame_specs:
 subprocess.run([ff,'-y','-v','error','-ss',str(t),'-i',str(source.parent/clip),'-frames:v','1','-vf','scale=1280:-2',str(work/'context'/name)],check=True)
(work/'frame-map.json').write_text(json.dumps([{'name':n,'clip':c,'t':t} for n,c,t in frame_specs],indent=2))
sheet=Image.new('RGB',(1280,1200),'#101010')
font=ImageFont.truetype('C:/Windows/Fonts/arial.ttf',24)
times=[0.5,1.5,2.5,3.5,4.5,5.5,6.5,8.5]
for i,t in enumerate(times):
 p=work/f'tile{i+1}.png'
 subprocess.run([ff,'-y','-v','error','-ss',str(t),'-i',str(source),'-frames:v','1','-vf','scale=320:-2',str(p)],check=True)
 im=Image.open(p).convert('RGB'); im.thumbnail((320,560))
 x=(i%4)*320; y=(i//4)*600
 sheet.paste(im,(x+(320-im.width)//2,y))
 ImageDraw.Draw(sheet).text((x+8,y+566),f'{i+1} | 00:{t:06.3f}',font=font,fill='white')
sheet.save(work/'context/sheet.png')
(work/'sheet-map.json').write_text(json.dumps({'source':source.name,'times':times,'tileSize':[320,560],'sheetSize':[1280,1200]},indent=2))
