#!/usr/bin/perl
# Running sub-agents of every Claude session in a herdr terminal, read from Claude's own files (no hooks).
# Usage: subagents.pl <claude dir>. One line each: terminal, agent id, started (s), then its .meta.json, tab-separated.
# Each session also gets a line: S, terminal, status, statusUpdatedAt (ms), session id, 1 when its last turn ended.
# A sub-agent has ended when its meta says finished, or its transcript's last line ends a turn (end_turn) or is Claude's
# interrupt line (a stopped one is never marked finished). One last written before this Claude process started died with
# an earlier one. An idle session runs nothing in the background, so it is not looked into.
# One process per run (it runs every 1.5 s while an agent works); on macOS one `ps` for every session's terminal.
use strict;
use warnings;

my $c = shift // exit 0;
my $INTERRUPT = qr/"text":"\[Request interrupted by user/;

sub slurp {
  open(my $fh, '<', $_[0]) or return undef;
  local $/;
  my $s = <$fh>;
  return $s;
}

sub tail_bytes {
  my ($path, $n) = @_;
  open(my $fh, '<', $path) or return '';
  my $size = -s $fh;
  seek($fh, $size > $n ? $size - $n : 0, 0);
  local $/;
  return <$fh> // '';
}

my @sessions = grep { m{/(\d+)\.json$} && -f } glob("$c/sessions/*.json");
my %term;
my @pids = map { m{/(\d+)\.json$}; $1 } @sessions;
for my $pid (@pids) {
  my $env = slurp("/proc/$pid/environ") // next;
  $term{$pid} = $1 if $env =~ /(?:^|\0)HC_TERMINAL_ID=([^\0]*)/;
}
my @ask = grep { !exists $term{$_} } @pids;
if (@ask && open(my $ps, '-|', 'ps', 'eww', '-o', 'pid=,command=', '-p', join(',', @ask))) {
  while (<$ps>) {
    next unless /^\s*(\d+)\s/;
    my $pid = $1;
    $term{$pid} = $1 if !exists $term{$pid} && / HC_TERMINAL_ID=(\S*)/;
  }
  close($ps);
}

for my $s (@sessions) {
  my ($pid) = $s =~ m{/(\d+)\.json$};
  my $t = $term{$pid};
  next unless defined $t && $t ne '';
  my $line = slurp($s) // next;
  ($line) = split /\n/, $line;
  next unless defined $line;
  my ($sid) = $line =~ /.*"sessionId": *"([A-Za-z0-9-]*)"/;
  my ($born) = $line =~ /.*"startedAt": *([0-9]*)/;
  my ($st) = $line =~ /.*"status": *"([a-z]*)"/;
  my ($at) = $line =~ /.*"statusUpdatedAt": *([0-9]*)/;
  next unless defined $sid && $sid ne '';
  $st //= '';
  $at //= '';
  my $ended = 0;
  if ($st ne 'idle') {
    # Claude still reports working while background work runs after its turn: the transcript's last turn marker says.
    for my $f (glob("$c/projects/*/$sid.jsonl")) {
      next unless -f $f;
      my @m = tail_bytes($f, 262144) =~ /("subtype":"turn_duration"|"type":"api-request"|$INTERRUPT)/g;
      $ended = 1 if @m && $m[-1] !~ /api-request/;
    }
  }
  print "S\t$t\t$st\t$at\t$sid\t$ended\n";
  next if $st eq 'idle';
  my $since = int(($born || 0) / 1000);
  for my $d (glob("$c/projects/*/$sid/subagents")) {
    next unless -d $d;
    for my $m (glob("$d/agent-*.meta.json")) {
      my $meta = slurp($m) // next;
      next if $meta =~ /"finished": *true/;
      (my $j = $m) =~ s/\.meta\.json$/.jsonl/;
      next unless -f $j;
      my ($last) = tail_bytes($j, 262144) =~ /([^\n]*)\n?\z/;
      next if defined $last && $last =~ /"stop_reason":"end_turn"|$INTERRUPT/;
      next unless (stat $j)[9] >= $since;
      my ($id) = $m =~ m{/agent-(.*)\.meta\.json$};
      # A running sub-agent's meta is written once, when it starts.
      $meta =~ tr/\n//d;
      print "$t\t$id\t" . (stat $m)[9] . "\t$meta\n";
    }
  }
}
