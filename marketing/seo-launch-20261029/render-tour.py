"""Render a clearly labelled screenshot tour without driving a browser.

Requires Pillow and FFMPEG_BIN pointing to an existing FFmpeg executable.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import os
import subprocess

root = Path(__file__).resolve().parents[2]
out = Path(__file__).resolve().parent
frames = root / 'output/seo-20261029/video-frames'
frames.mkdir(parents=True, exist_ok=True)
font_path = 'C:/Windows/Fonts/segoeui.ttf'
bold_path = 'C:/Windows/Fonts/segoeuib.ttf'
scenes = [
    ('04-discussion.png', 'Обсуждения для своей компании', 'Договоритесь о встрече и сохраните нужные ссылки.'),
    ('02-voice-room.png', 'Соберитесь в голосовой комнате', 'Голос, участники и демонстрация экрана рядом.'),
    ('03-noise-suppression.png', 'Проверьте настройки звука', 'Послушайте свой голос и выберите подходящий режим.'),
]
for i, (file, title, subtitle) in enumerate(scenes):
    frame = Image.new('RGB', (1920,1080), '#171719')
    draw = ImageDraw.Draw(frame)
    draw.text((70,28), 'TarnVeil · обзор интерфейса', font=ImageFont.truetype(bold_path,26),fill='#bcaaff')
    draw.text((70,72),title,font=ImageFont.truetype(bold_path,44),fill='#eef2ff')
    draw.text((70,130),subtitle,font=ImageFont.truetype(font_path,26),fill='#c1c5d2')
    shot = Image.open(root/'marketing/screenshots'/file).convert('RGB')
    shot.thumbnail((1650,825), Image.Resampling.LANCZOS)
    frame.paste(shot, ((1920-shot.width)//2, 192))
    draw.text((70,1031),'Демонстрационные участники · проект в бете',font=ImageFont.truetype(font_path,20),fill='#a9a9b7')
    draw.text((1360,1028),'tarnveil.ru · можно начать гостем',font=ImageFont.truetype(bold_path,23),fill='#bcaaff')
    frame.save(frames/f'{i:02}.png')
subprocess.run([os.environ['FFMPEG_BIN'],'-y','-loglevel','error','-framerate','1/6','-i',str(frames/'%02d.png'),'-vf','fps=30,format=yuv420p','-c:v','libx264','-preset','medium','-crf','20','-movflags','+faststart',str(out/'interface-tour.mp4')],check=True)
print(out/'interface-tour.mp4')
