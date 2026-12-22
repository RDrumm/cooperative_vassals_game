#!/usr/bin/env perl
# Writes the copy of the repository files that check_secrets.sh gives to gitleaks, which would otherwise silently not
# read some of them. Reads NUL-separated paths (relative to the current folder) from stdin.
#
#   scan_copy.pl <output folder> <map file>
#
# gitleaks (8.30.1) skips a file whose name contains an archive extension (".br", ".zip", ...) or whose bytes look
# like an application (at the start or at a fixed offset up to 32 KiB), and cuts a large file at about 125,000 bytes,
# losing what is cut in two. So each file is written as one or more pieces, <n>/<neutral name>:
#   - the name keeps its last extension, for rules that match on it, unless that extension starts like an archive's;
#     every other dot becomes "_";
#   - each piece starts with PAD empty lines, which moves the content past every offset gitleaks looks at;
#   - a piece holds at most PIECE bytes of the file, so gitleaks reads it in one go, and overlaps the one before by
#     OVERLAP bytes, so nothing shorter than that is cut in two;
#   - NUL bytes and byte order marks are removed, so UTF-16 text is read.
# The map file has one line per piece: <n> TAB <lines of the file before the piece, minus PAD> TAB <path>.
use strict;
use warnings;

use constant { PAD => 33_000, PIECE => 60_000, OVERLAP => 8_000 };

my ($out, $map_file) = @ARGV;
die "usage: scan_copy.pl <output folder> <map file>\n" unless defined $map_file;
binmode STDIN;
local $/ = "\0";
my @paths = <STDIN>;
chomp @paths;
open my $map, '>:raw', $map_file or die "$map_file: $!\n";
my $padding = "\n" x PAD;
my $number = 0;

for my $path (@paths) {
	local $/;
	open my $in, '<:raw', $path or die "$path: $!\n";
	my $data = <$in> // '';
	close $in;
	$data =~ s/\A(?:\xEF\xBB\xBF|\xFF\xFE|\xFE\xFF)//;
	$data =~ tr/\0//d;

	my ($name) = $path =~ m{([^/]*)\z};
	my ($stem, $extension) = $name =~ /\A(.*)\.([^.]*)\z/s ? ($1, $2) : ($name, undef);
	$stem =~ s/[^A-Za-z0-9_-]/_/g;
	$stem = substr($stem, -100) if length($stem) > 100;
	if (defined $extension) {
		$extension =~ s/[^A-Za-z0-9_-]/_/g;
		my $archive = $extension =~ /\A(?:7z|br|bz2|gz|lz|lz4|rar|s2|sz|mz|tar|xz|zip|zst|zz)/i;
		$stem .= ($archive || length($extension) > 20 ? '_' : '.') . substr($extension, 0, 20);
	}

	my $length = length $data;
	my $start = 0;
	my $lines = 0;    # Line breaks before $start.
	while (1) {
		my $end = $start + PIECE;
		if ($end >= $length) {
			$end = $length;
		} else {
			# Cut after a line break when one is near.
			my $break = rindex($data, "\n", $end - 1);
			$end = $break + 1 if $break >= $start + PIECE / 2;
		}
		$number++;
		mkdir "$out/$number" or die "$out/$number: $!\n";
		open my $piece, '>:raw', "$out/$number/$stem" or die "$out/$number/$stem: $!\n";
		print {$piece} $padding, substr($data, $start, $end - $start);
		close $piece or die "$out/$number/$stem: $!\n";
		(my $shown = $path) =~ s/[\t\r\n]/?/g;
		print {$map} "$number\t", $lines - PAD, "\t$shown\n";
		last if $end == $length;

		my $next = $end - OVERLAP;
		my $break = rindex($data, "\n", $next);
		$next = $break + 1 if $break >= $next - OVERLAP && $break + 1 > $start;
		$lines += (substr($data, $start, $next - $start) =~ tr/\n//);
		$start = $next;
	}
}
close $map or die "$map_file: $!\n";
