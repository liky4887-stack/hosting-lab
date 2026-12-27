set -e
D=$(dirname "$(readlink -f "$0")")
cd ~
umask 077
ask(){
read -rp "$2 site URL: " U
read -rsp "API key: " K; echo
read -rsp "API secret: " S; echo
U="$U" K="$K" S="$S" node -e 'const e=process.env;require("fs").writeFileSync(process.argv[1],JSON.stringify({url:e.U.trim(),key:e.K.trim(),secret:e.S.trim()}))' "$1"
}
[ -f erp-old.json ] || ask erp-old.json OLD
ask erp-new.json NEW
node "$D/erp-move.mjs" export
node "$D/erp-move.mjs" import
node "$D/erp-move.mjs" verify
cp erp-new.json erp-old.json
echo SCHEMA_SWITCH_DONE
