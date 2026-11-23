#!/bin/sh
set -eu

secret_file=/etc/nginx/cloud-tg.htpasswd
runtime_dir=/run/cloud-tg

if [ ! -s "$secret_file" ]; then
    printf 'Cloud TG requires a nonempty auth secret at %s\n' "$secret_file" >&2
    exit 1
fi

install -d -o root -g nginx -m 0750 "$runtime_dir"
install -o root -g nginx -m 0640 "$secret_file" "$runtime_dir/cloud-tg.htpasswd"
