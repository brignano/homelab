#!/usr/bin/env sh
#
# Keep CT 100's eth0 on its link-local IPv6 address only.
#
# ifupdown runs this as /etc/network/if-up.d/ipv6-local-only each time the
# network starts (installed by ansible/roles/docker_lxc). Matter needs IPv6,
# but link-local is enough (docker/matterbridge/README.md). Safe to run again
# by hand: IFACE=eth0 scripts/ipv6-local-only.sh
#
# Undo: remove the installed hook, set accept_ra to 1 in
# /etc/sysctl.d/90-ipv6.conf and run `sysctl -p` on that file.
set -eu
[ "${IFACE:-}" = eth0 ] || exit 0
# Never fail the network start over this.
sysctl -qw net.ipv6.conf.eth0.accept_ra=0 || true
ip -6 addr flush dev eth0 scope global || true
ip -6 route flush dev eth0 proto ra || true
