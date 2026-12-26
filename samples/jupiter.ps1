param([string]$Wav)
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice.SelectVoice("Microsoft Zira Desktop")
$voice.Rate = 1
$voice.SetOutputToWaveFile($Wav)
$voice.SpeakSsml(@'
<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US">
<break time="500ms"/>This is Jupiter, and its day lasts only ten hours.
<break time="900ms"/>You could line up eleven Earths across it.
<break time="900ms"/>Its Great Red Spot is a storm, wider than our whole planet.
<break time="900ms"/>And it has been raging for more than a hundred years.
<break time="900ms"/>In 1610, Galileo spotted four moons beside it.
<break time="800ms"/>All he needed was a small telescope.
<break time="800ms"/>So tonight, look up.
<break time="700ms"/>
</speak>
'@)
$voice.Dispose()
