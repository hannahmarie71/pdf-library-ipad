FROM python:3.12-slim-trixie

RUN apt-get update \
 && apt-get install -y --no-install-recommends poppler-utils poppler-data curl ca-certificates tzdata fonts-liberation fonts-urw-base35 \
      tesseract-ocr tesseract-ocr-eng tesseract-ocr-deu tesseract-ocr-fra tesseract-ocr-heb \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --uid 1000 --create-home reader \
 && mkdir /data /library /backups && chown reader:reader /data /backups

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 LANG=C.UTF-8 LIBRARY=/library DATA=/data BACKUPS=/backups PORT=8900
WORKDIR /app
COPY app/ /app/
USER reader
EXPOSE 8900
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["curl", "-fsS", "-o", "/dev/null", "http://127.0.0.1:8900/health"]
CMD ["python3", "server.py"]
