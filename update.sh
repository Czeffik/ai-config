#!/bin/bash
# Reconcile links using the same selection and safety rules as installation.
operation=update
source "$(dirname -- "${BASH_SOURCE[0]}")/install.sh"
