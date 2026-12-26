# Speaks a script with a local Windows voice and records when each word starts.
param([string]$Wav, [string]$Json)
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
# Word positions are reported on a 16 kHz clock, so record at 16 kHz.
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$voice.SetOutputToWaveFile($Wav, $format)
$words = New-Object System.Collections.ArrayList
$voice.add_SpeakProgress({ param($s, $e) [void]$words.Add(@{ text = $e.Text; start = $e.AudioPosition.TotalSeconds }) })
$ssml = @'
<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US">
<break time="900ms"/>Most people think editing a video takes hours.
<break time="1400ms"/>The secret is to cut the,
<break time="1100ms"/>The secret is to cut the silence before you touch anything else.
<break time="1700ms"/>First, remove every long pause. Then add captions, because most viewers watch without sound.
<break time="1200ms"/>I tested this on fifty clips last month, and watch time went up by thirty percent.
<break time="1500ms"/>Try it on your next reel today.
<break time="1300ms"/>
</speak>
'@
$voice.SpeakSsml($ssml)
$voice.Dispose()
ConvertTo-Json @($words) | Out-File -Encoding ascii $Json
