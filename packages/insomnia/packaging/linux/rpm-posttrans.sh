#!/bin/sh
# After the whole transaction. Upgrading from 0.17.2 or earlier runs that
# version's own removal script last, which takes the `insomnium` command and the
# AppArmor profile away from the new one: put them back.
app=/opt/Insomnium/insomnium
[ -x "$app" ] || exit 0

if [ ! -e /usr/bin/insomnium ]; then
  if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --install /usr/bin/insomnium insomnium "$app" 100 || ln -sf "$app" /usr/bin/insomnium
  else
    ln -sf "$app" /usr/bin/insomnium
  fi
fi

profile=/opt/Insomnium/resources/apparmor-profile
if [ ! -f /etc/apparmor.d/insomnium ] && [ -f "$profile" ] && apparmor_status --enabled >/dev/null 2>&1 \
  && apparmor_parser --skip-kernel-load --debug "$profile" >/dev/null 2>&1; then
  cp -f "$profile" /etc/apparmor.d/insomnium
  apparmor_parser --replace --write-cache --skip-read-cache /etc/apparmor.d/insomnium || true
fi
exit 0
