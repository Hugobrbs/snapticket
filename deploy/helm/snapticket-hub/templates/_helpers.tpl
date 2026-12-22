{{- define "hub.labels" -}}
app.kubernetes.io/name: snapticket-hub
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "hub.image" -}}
{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}{{ with .Values.image.digest }}@{{ . }}{{ end }}
{{- end }}

{{/* Relais obligatoire (trustProxy), et whisper-server du même pod. */}}
{{- define "hub.config" -}}
{{- if not .Values.config.projects }}{{ fail "config.projects est vide : déclarez au moins une app" }}{{ end -}}
{{- $config := mergeOverwrite (dict "trustProxy" true) (deepCopy .Values.config) -}}
{{- if .Values.whisper.enabled -}}
{{- $config = mergeOverwrite $config (dict "transcription" (dict "url" "http://127.0.0.1:8080")) -}}
{{- end -}}
{{- toPrettyJson $config -}}
{{- end }}

{{- define "hub.containerSecurity" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities: { drop: [ALL] }
{{- end }}
