param([Parameter(Mandatory=$true)][string]$OutputDirectory)

$lines = @(
  'From the Pipelines overview, I click New pipeline.',
  'I select Describe it to the Assistant.',
  'I ask it to organize new files automatically, and ask me when a destination is unclear.',
  'The Assistant drafts the flow. I ask it to add AI Decide.',
  'I import the checked draft and open AI Decide.',
  'Its prompt names the destinations. The Uncertain output leads to Ask me.',
  'Now I start the pipeline.',
  'Three ordinary files arrive. The AI routes each one and the move actions finish automatically.',
  'This archive is ambiguous, so the pipeline stops and asks where it should go.',
  'I choose Documents. The last file moves, and all four items are done.'
)

New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
$voice = New-Object -ComObject SAPI.SpVoice
$voices = $voice.GetVoices()
$voice.Voice = $voices.Item([Math]::Min(1, $voices.Count - 1))
$voice.Rate = 1
for ($i = 0; $i -lt $lines.Count; $i++) {
  $stream = New-Object -ComObject SAPI.SpFileStream
  $stream.Open((Join-Path $OutputDirectory ("{0:D2}.wav" -f $i)), 3, $false)
  $voice.AudioOutputStream = $stream
  [void]$voice.Speak($lines[$i])
  $stream.Close()
}
