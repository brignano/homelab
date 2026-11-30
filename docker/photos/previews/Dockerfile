# HEIC -> JPEG preview converter (scripts/photos-previews.sh). Pillow's wheels
# bundle libheif through pillow-heif, so no apt layer is needed.
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
RUN pip install --no-cache-dir pillow==13.0.0 pillow-heif==1.8.1
COPY convert.py /convert.py
ENTRYPOINT ["nice", "-n", "19", "python", "-u", "/convert.py"]
