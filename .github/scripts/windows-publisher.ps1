# Compare the full encoded public identity, including locality. The short-lived
# signing certificate may rotate. Never print a rejected subject to CI logs.
function Assert-OrdinPublisher([System.Security.Cryptography.X509Certificates.X509Certificate2]$Certificate) {
  $expected = $env:ORDIN_WINDOWS_PUBLISHER_SHA256
  if (!$Certificate -or $expected -notmatch '^[a-f0-9]{64}$') {
    throw 'Missing verified publisher or approved subject hash.'
  }
  $actual = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Certificate.SubjectName.RawData))
  if ($actual -ne $expected) {
    throw 'Certificate subject differs from the approved business publisher. Upload blocked.'
  }
}
