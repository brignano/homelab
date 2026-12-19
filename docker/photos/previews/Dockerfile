# HEIC -> JPEG preview converter (scripts/photos-previews.sh). Pillow's wheels
# bundle libheif through pillow-heif, so no apt layer is needed.
FROM python:3.12-slim@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14
RUN pip install --no-cache-dir pillow==13.0.0 pillow-heif==1.8.1
COPY convert.py /convert.py
ENTRYPOINT ["nice", "-n", "19", "python", "-u", "/convert.py"]
