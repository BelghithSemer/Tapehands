#!/usr/bin/env bash
# samples/speaker.mp4: the synthetic voice over a moving stand-in figure, shot "badly" (dim, blue, flat).
set -e; cd "$(dirname "$0")/../.."; FF=$(ls .tools/ffmpeg/*/bin/ffmpeg.exe)
"$FF" -v error -y -f lavfi -i "gradients=s=1080x1920:r=30:c0=0xb8b8b6:c1=0x8a8a88:x0=0:y0=0:x1=1080:y1=1920:speed=0.00001:seed=3" \
 -f lavfi -i "color=0xffffff:s=900x1500:r=30,format=rgba,geq=r='if(lt(hypot((X-450)/210,(Y-300)/270),1),if(lt(hypot((X-450)/215,(Y-190)/170),1)*lt(Y,190),60,205),if(gt(Y,900),40,52))':g='if(lt(hypot((X-450)/210,(Y-300)/270),1),if(lt(hypot((X-450)/215,(Y-190)/170),1)*lt(Y,190),42,150),if(gt(Y,900),96,110))':b='if(lt(hypot((X-450)/210,(Y-300)/270),1),if(lt(hypot((X-450)/215,(Y-190)/170),1)*lt(Y,190),34,120),if(gt(Y,900),92,104))':a='if(lt(hypot((X-450)/210,(Y-300)/270),1)+lt(hypot((X-450)/400,(Y-1050)/480),1)+gt(Y,1050)*lt(abs(X-450),400)+lt(abs(X-450),80)*between(Y,500,650),255,0)',trim=end_frame=1,loop=-1:1" \
 -i samples/synthetic.mp4 -filter_complex "[0][1]overlay=x='90+14*sin(t*1.3)':y='430+9*sin(t*2.9)':shortest=0,colorchannelmixer=rr=.74:gg=.82:bb=.97,eq=contrast=.72:brightness=-.1,format=yuv420p[v]" \
 -map "[v]" -map 2:a -t 34.76 -c:v libx264 -preset veryfast -crf 18 -c:a copy samples/speaker.mp4
