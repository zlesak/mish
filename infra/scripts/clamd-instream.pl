#!/usr/bin/perl
# Minimal clamd INSTREAM client — the same protocol the application uses for the VIRUS_SCAN step.
#
#   clamd-instream.pl <host> <port> -          scan stdin
#   clamd-instream.pl <host> <port> <bytes>    scan <bytes> of random data
#
# Prints clamd's reply ("stream: OK", "stream: <name> FOUND", "INSTREAM size limit exceeded. ERROR").
# clamdscan is not used on purpose: it caps the stream at the StreamMaxLength of its *own* config
# and sends only that prefix, so it would report OK for a file clamd never saw in full.
# No connection, or no reply: "connection error: ..." on stderr and exit 3, as the other probes (smoke.sh).
use strict;
use warnings;
use IO::Socket::INET;

my ($host, $port, $what) = @ARGV;
die "usage: $0 host port (-|bytes)\n" unless defined $what;
$SIG{PIPE} = 'IGNORE';    # clamd closes the socket when the limit is hit; read its reply anyway

sub no_connection {
  print STDERR "connection error: clamd $host:$port: @_\n";
  exit 3;
}

my $sock = IO::Socket::INET->new(PeerAddr => $host, PeerPort => $port, Proto => 'tcp')
  or no_connection($@ || $!); # $@ holds the reason; $! alone says "Invalid argument" for an unknown host
binmode $sock;
print {$sock} "zINSTREAM\0" or die "write: $!\n";

my $in;
my $remaining = -1;
if ($what eq '-') {
  $in = \*STDIN;
} else {
  open($in, '<', '/dev/urandom') or die "urandom: $!\n";
  $remaining = $what;
}
binmode $in;

my $chunk = 1 << 20;
while (1) {
  my $want = $remaining < 0 ? $chunk : ($remaining < $chunk ? $remaining : $chunk);
  last if $want == 0;
  my $n = read($in, my $buf, $want);
  last unless $n;
  $remaining -= $n if $remaining >= 0;
  last unless print {$sock} pack('N', $n) . $buf;    # stop writing once clamd has given up
}
print {$sock} pack('N', 0);

local $/ = "\0";
my $reply = <$sock> // '';
no_connection('closed without a reply') if $reply eq '';
$reply =~ s/\0$//;
print "$reply\n";
