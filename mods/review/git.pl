# Every git read of the review panel, one process per read: git.pl <command> [args], run in the folder shown.
# Output: sections "\x1e<name>\n<body>", a body's fields separated by NUL. Reads never write under .git.
use strict; use warnings;
use Cwd ();

$ENV{GIT_OPTIONAL_LOCKS} = 0;
my @GIT = qw(git -c core.fsmonitor=false -c diff.autoRefreshIndex=false -c core.quotePath=false);
my ($FILE_LINES, $FILE_BYTES, $ALL_BYTES, $LINE) = (4000, 300_000, 2_500_000, 2000);
my @DIFF = qw(diff --no-ext-diff --no-textconv --no-color -M);
binmode STDOUT;
open(my $err, '>&', \*STDERR);
open(STDERR, '>', '/dev/null');

sub pipe_from { my $pid = open(my $p, '-|', @GIT, @_) or return; binmode $p; return $p; }
sub git { my $p = pipe_from(@_) or return ''; local $/; my $s = <$p>; close $p; return $s // ''; }
sub line { my $s = git(@_); $s =~ s/\n\z//; return $s; }
sub section { my ($name, @f) = @_; print "\x1e$name\n", join("\0", map { my $x = $_ // ''; $x =~ tr/\x1e\0//d; $x } @f); }
sub fail { section('error', @_); exit 0; }
sub slurp { open(my $f, '<', $_[0]) or return ''; binmode $f; local $/; my $s = <$f>; return $s // ''; }
sub clip { my $l = $_[0]; return length($l) > $LINE ? substr($l, 0, $LINE) . "\x{e2}\x{80}\x{a6}\n" : $l; }

sub repo {
  my ($top, $dir, $common) = split /\n/, git(qw(rev-parse --path-format=absolute --show-toplevel --absolute-git-dir --git-common-dir));
  fail('norepo', 'Not a git repository') unless $top;
  chdir $top;
  my $head = slurp("$dir/HEAD");
  my $branch = $head =~ m{^ref: refs/heads/(.+)$}m ? $1 : '';
  return ($top, $dir, $common, $branch, $branch ? '' : substr($head, 0, 9));
}

# origin's default branch, else main or master.
sub default_base {
  my @names = qw(refs/remotes/origin/main refs/remotes/origin/master refs/heads/main refs/heads/master);
  my %ref = map { my ($r, $s) = split /\t/, $_, -1; ($r => $s || $r) } split /\n/, git('for-each-ref', '--format=%(refname)%09%(symref)', 'refs/remotes/origin/HEAD', @names);
  for ('refs/remotes/origin/HEAD', @names) { if (my $r = $ref{$_}) { $r =~ s{^refs/(remotes|heads)/}{}; return $r; } }
  return '';
}

sub quoted { my $p = $_[0]; return $p unless $p =~ /["\\\x00-\x1f\x7f]/; $p =~ s/(["\\])/\\$1/g; $p =~ s/\t/\\t/g; $p =~ s/\n/\\n/g; return $p; }
sub header { my ($a, $b) = map { quoted($_) } @_; my ($x, $y) = ("a/$a", "b/$b"); $x = "\"$x\"" if $a ne $_[0]; $y = "\"$y\"" if $b ne $_[1]; return "diff --git $x $y"; }

# One `git diff` for the file list, the counts and the patches.
sub diff_files {
  my ($p) = @_;
  my (@files, %at, %by);
  {
    local $/ = "\0";
    while (defined(my $rec = <$p>)) {
      chomp $rec;
      last if $rec eq '';
      if ($rec =~ /^:(\d+) (\d+) \S+ \S+ ([A-Z])/) {
        my ($om, $nm, $s) = ($1, $2, $3);
        chomp(my $path = <$p>); my $old = '';
        if ($s eq 'R' || $s eq 'C') { $old = $path; chomp($path = <$p>); }
        next if exists $at{$path} && $files[$at{$path}]{s} eq 'U';
        if (exists $at{$path}) { $files[$at{$path}]{s} = 'U' if $s eq 'U'; next; }
        push @files, { s => $s, path => $path, old => $old, mode => $om ne $nm, add => 0, del => 0, body => '', flag => '' };
        $at{$path} = $#files; $by{header($old || $path, $path)} = $#files;
      } elsif ($rec =~ /^(\d+|-)\t(\d+|-)\t(.*)\z/s) {
        my ($a, $d, $path) = ($1, $2, $3);
        if ($path eq '') { <$p>; chomp($path = <$p>); }
        next unless defined(my $i = $at{$path});
        @{$files[$i]}{qw(add del)} = ($a eq '-' ? 0 : $a, $d eq '-' ? 0 : $d); $files[$i]{flag} = 'b' if $a eq '-';
      }
    }
  }
  my ($f, $n, $all, $on) = (undef, 0, 0, 0);
  while (defined(my $l = <$p>)) {
    if ($l =~ /^diff --git /) { chomp $l; my $i = $by{$l}; $f = defined $i ? $files[$i] : undef; ($n, $on) = (0, 0); next; }
    next unless $f;
    $on = 1 if !$on && $l =~ /^@@ /;
    next if !$on || $f->{flag};
    $l = clip($l);
    if (++$n > $FILE_LINES || length($f->{body}) > $FILE_BYTES || $all > $ALL_BYTES) { $f->{flag} = 'g'; $all -= length $f->{body}; $f->{body} = ''; next; }
    $f->{body} .= $l; $all += length $l;
  }
  close $p;
  # A file only touched (same text and mode), or only whitespace with -w, isn't a change.
  return grep { $_->{s} ne 'M' || $_->{mode} || $_->{flag} || $_->{add} || $_->{del} } @files;
}
sub print_files { section('file', @{$_}{qw(s path old add del flag body)}) for @_; }

# changes <work|branch|commit> <base or sha> <1: ignore whitespace>
sub changes {
  my ($scope, $arg, $ws) = @_;
  my ($top, $dir, $common, $branch, $detached) = repo();
  section('repo', $top, $dir, $common, $branch, $detached);
  my @ws = $ws ? ('-w') : ();
  my $head = line(qw(rev-parse -q --verify HEAD));
  my ($since, $to, $dirty) = ($head || line(qw(hash-object -t tree /dev/null)), '', undef);
  if ($scope eq 'branch') {
    my $default = default_base();
    my $base = $arg || $default;
    section('base', $base, $default);
    fail('nobase', 'No main or master branch to compare with') unless $base;
    $since = $head ? line('merge-base', 'HEAD', $base) : '';
    fail('nobase', "No common history with $base") unless $since;
    section('commits', git(qw(log -n 100 --format=%H%x09%ct%x09%an%x09%s), "$since..HEAD"));
    $dirty = pipe_from(@DIFF, '-U0', 'HEAD');
  } elsif ($scope eq 'commit') {
    $to = $arg;
    $since = line('rev-parse', '-q', '--verify', "$arg^1") || line(qw(hash-object -t tree /dev/null));
    section('commit', split /\t/, line(qw(show -s --format=%H%x09%ct%x09%an%x09%s), $arg), 4);
  }
  section('since', $since, $to);
  print_files(diff_files(pipe_from(@DIFF, @ws, qw(--raw --numstat -p -z), $since, $to || ())));
  if ($dirty) {
    # Per file, its uncommitted hunks: "<new start>,<new count>,<old count>".
    my ($path, %hunks);
    while (defined(my $l = <$dirty>)) {
      if ($l =~ m{^\+\+\+ b/(.*?)\t?$}) { $path = $1 }
      elsif ($l =~ m{^--- a/(.*?)\t?$}) { $path = $1 }
      elsif (defined $path && $l =~ /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/) { push @{$hunks{$path}}, join(',', $2, $3 // 1, $1 // 1) }
      elsif ($l =~ /^diff --git /) { undef $path }
    }
    close $dirty;
    section('dirty', $_, join(' ', @{$hunks{$_}})) for keys %hunks;
  }
  section('end');
}

# patch <since> <to or ""> <1: ignore whitespace> <path> [old path]: one file's whole patch.
sub patch {
  my ($since, $to, $ws, $path, $old) = @_;
  repo();
  ($FILE_LINES, $FILE_BYTES, $ALL_BYTES) = (30_000, 4_000_000, 4_000_000);
  print_files(diff_files(pipe_from(@DIFF, $ws ? '-w' : (), qw(--raw --numstat -p -z), $since, $to || (), '--', $path, $old || ())));
}

# fresh: untracked files, the first 200 with their text.
sub fresh {
  repo();
  my @paths = split /\0/, git(qw(ls-files --others --exclude-standard -z));
  my ($all, $n) = (0, 0);
  section('count', scalar @paths);
  for my $path (@paths > 1000 ? @paths[0 .. 999] : @paths) {
    my ($add, $flag, $body) = (0, '', '');
    if (++$n > 200 || $all > $ALL_BYTES || -l $path || !-f $path || -s _ > $FILE_BYTES) { $flag = -l $path || -d $path ? 'x' : 'g' }
    else {
      my $s = slurp($path);
      if (index(substr($s, 0, 8000), "\0") >= 0) { $flag = 'b' }
      elsif (length $s) {
        my @l = split /^/, $s; $add = @l; $all += length $s;
        if ($add > $FILE_LINES) { $flag = 'g' } else { $l[-1] .= "\n" unless $l[-1] =~ /\n\z/; $body = "@@ -0,0 +1,$add @@\n" . join('', map { '+' . clip($_) } @l); }
      }
    }
    section('file', '?', $path, '', $add, 0, $flag, $body);
  }
  section('end');
}

# branches: local ones, then origin and other remotes' names, newest commit first.
sub branches {
  my ($top, $dir, $common, $branch) = repo();
  my $r = pipe_from(qw(for-each-ref --sort=-committerdate), '--format=%(committerdate:unix)%09%(refname:lstrip=2)%09%(symref)', 'refs/remotes');
  my $l = pipe_from(qw(for-each-ref --sort=-committerdate), '--format=%(committerdate:unix)%09%(refname:lstrip=2)%09%(upstream:lstrip=2)%09%(worktreepath)', 'refs/heads');
  my ($local, $remote); { local $/; $local = <$l>; $remote = <$r>; }
  section('repo', $top, $dir, $common, $branch);
  section('default', default_base());
  section('local', $local);
  section('remote', join '', map { s/\t\n\z/\n/r } grep { /\t\n\z/ } split /^/, $remote // '');
  section('end');
}

# switch <branch> <1: a remote's branch, made local>
sub switch_to {
  my ($name, $track) = @_;
  $ENV{GIT_OPTIONAL_LOCKS} = 1;
  open(STDERR, '>&', \*STDOUT);
  $| = 1; print "\x1eout\n";
  my $code = system('git', 'switch', $track ? ('--track', $name) : $name);
  print "\x1ecode\n", $code >> 8;
}

# dir <folder>...: each folder's entries ("" is the top), "d" or "f", "i" when git ignores it, then the name.
sub dirs {
  my @out; my @all;
  for my $dir (@_) {
    opendir(my $h, $dir eq '' ? '.' : $dir) or next;
    my @e = grep { $_ ne '.' && $_ ne '..' && $_ ne '.git' } readdir $h;
    my $more = @e > 3000; splice @e, 3000 if $more;
    my $pre = $dir eq '' ? '' : "$dir/";
    push @out, [$dir, $more, map { [$_, -d "$pre$_" ? 'd' : 'f'] } @e];
    push @all, map { "$pre$_" } @e;
  }
  my %ignored;
  if (@all) {
    pipe(my $in, my $w);
    my $pid = fork();
    if (!$pid) { close $in; binmode $w; print $w join("\0", @all), "\0"; close $w; require POSIX; POSIX::_exit(0); }
    close $w; open(STDIN, '<&', $in); close $in;
    %ignored = map { $_ => 1 } split /\0/, git(qw(check-ignore -z --stdin));
    waitpid $pid, 0;
  }
  for my $d (@out) {
    my ($dir, $more, @e) = @$d; my $pre = $dir eq '' ? '' : "$dir/";
    section('dir', $dir, $more ? 1 : '', map { $_->[1] . ($ignored{"$pre$_->[0]"} ? 'i' : '-') . $_->[0] } sort { $a->[1] cmp $b->[1] || lc $a->[0] cmp lc $b->[0] } @e);
  }
  section('end');
}

# find <query> <limit>: tracked files (or, outside git, any) whose path has every word's letters in order, best first.
sub find {
  my ($q, $limit) = @_;
  my $list = git(qw(ls-files -z));
  if ($list eq '') { open(my $p, '-|', 'find', '.', '-type', 'f', '-not', '-path', '*/.*/*', '-not', '-path', '*/node_modules/*', '-print0'); local $/; $list = <$p> // ''; $list =~ s{(^|\0)\./}{$1}g; }
  my @words = split ' ', lc $q;
  my @paths = split /\0/, $list; my @low = split /\0/, lc $list;
  my @hits = 0 .. $#paths;
  for my $w (@words) { my $re = join '', map { my $c = quotemeta; "[^$c]*$c" } split //, $w; $re = qr/^$re/; @hits = grep { $low[$_] =~ $re } @hits; }
  my @parts = map { my @c = map { quotemeta } split //, $_; [$_, join('(?:[^/]*[^a-z0-9/])?', @c), join('', map { "[^$_]*$_" } @c)] } @words;
  my @scored = map {
    my $p = $low[$_]; my $cut = rindex($p, '/') + 1; my $base = substr($p, $cut); my $s = 0;
    for (@parts) {
      my ($w, $part, $loose) = @$_; my $i = index($base, $w);
      if ($i == 0) { my $rest = substr($base, length $w); $s += $rest eq '' || $rest =~ /^\.[^.]+\z/ ? 1000 : 800 }
      elsif ($i > 0) { $s += substr($base, $i - 1, 1) =~ /[^a-z0-9]/ ? 700 : 600 }
      elsif (($i = index($p, $w)) >= 0) { $s += $i == 0 || substr($p, $i - 1, 1) =~ /[^a-z0-9]/ ? 450 : 350 }
      else { $s += $base =~ /(?:^|[^a-z0-9])$part/ ? 300 : $base =~ /^$loose/ ? 200 : 50 }
    }
    [$s - length($p) / 4, $paths[$_]]
  } @hits;
  section('count', scalar @hits);
  @scored = sort { $b->[0] <=> $a->[0] || $a->[1] cmp $b->[1] } @scored;
  section('files', join "\n", map { $_->[1] } @scored > $limit ? @scored[0 .. $limit - 1] : @scored);
}

# grep <text>: lines with the text, tracked files, "path\tline\ttext".
sub grep_text {
  my $p = pipe_from(qw(grep -nIiF -z --max-count=20 -e), $_[0]) or return;
  my ($n, $out) = (0, '');
  while (defined(my $l = <$p>)) { my ($path, $at, $text) = split /\0/, $l, 3; next unless defined $text; $text =~ s/^\s+|\s+\z//g; $out .= "$path\t$at\t" . substr($text, 0, 300) . "\n"; last if ++$n >= 300; }
  section('lines', $out);
}

# touched <n>: files the folder's newest Claude conversation read or edited, newest first.
sub touched {
  my $cwd = $ENV{PWD} && -d $ENV{PWD} ? $ENV{PWD} : Cwd::getcwd(); my %seen; my @out;
  for my $dir (Cwd::getcwd(), $cwd) {
    (my $slug = $dir) =~ s/[^A-Za-z0-9]/-/g;
    my ($log) = map { $_->[1] } sort { $b->[0] <=> $a->[0] } map { [(stat $_)[9], $_] } glob("$ENV{HOME}/.claude/projects/$slug/*.jsonl") or next;
    open(my $h, '<:raw', $log) or next; my $size = -s $h; seek $h, $size - 4_000_000, 0 if $size > 4_000_000;
    my @lines = <$h>;
    for (reverse @lines) { next unless /"name":"(?:Read|Edit|Write)"/ && /"file_path":"([^"\\]+)"/; push @out, $1 if !$seen{$1}++ && -f $1; last if @out >= $_[0]; }
    last if @out;
  }
  section('files', join "\n", @out);
}

# picture <folder> <file>...: copies pictures into a folder of the app (it draws no others), named by path, time and size.
sub picture {
  my $to = shift; my @names;
  system('mkdir', '-p', $to);
  for my $file (@_) {
    my ($size, $at) = (stat $file)[7, 9]; my ($ext) = $file =~ /\.(\w+)\z/;
    if (!$at || $size > 30_000_000) { push @names, ''; next }
    my $h = 5381; $h = ($h * 33 + ord) % 281474976710656 for split //, $file;
    my $name = sprintf('%x-%x-%x.%s', $h, $at, $size, lc $ext);
    system('cp', $file, "$to/$name") if !-f "$to/$name";
    utime undef, undef, "$to/$name"; push @names, $name;
  }
  my @old = sort { -M $a <=> -M $b } glob("$to/*"); unlink @old[60 .. $#old] if @old > 60;
  section('names', @names);
}

my %run = (picture => \&picture, touched => \&touched, changes => \&changes, patch => \&patch, fresh => \&fresh, branches => \&branches, switch => \&switch_to, dirs => \&dirs, find => \&find, grep => \&grep_text);
my $cmd = shift @ARGV // '';
($run{$cmd} or die "unknown command $cmd\n")->(@ARGV);
